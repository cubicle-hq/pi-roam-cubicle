// The server's SSH relay: each holder shares one ticket per Box, every channel passes the wake gate, and a ticket ends a
// grace after its last reference drops (TDD D15).

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { afterEach, test } from "node:test";
import { Cubicle } from "@cubicle-hq/sdk";
import { Connection, piEnvDaemons } from "@earendil-works/pi-roam/v1/server";
import { wakeGate } from "../src/server/gate.ts";
import { boxRelay, type Daemon, gatedOpen, type RelayOpen } from "../src/server/relay.ts";
import { relayed } from "../src/shared/relayed.ts";
import { fakeCubicle } from "./fake-cubicle.ts";

const org = "acme";

const connection = { id: "connection-1", applicationId: "pi-roam", org: { name: org }, permissions: ["boxes:connect"] };

// A UUID, since the SDK reads any other reference as a Box name in the org.
const boxId = "77777777-7777-4777-8777-777777777777";

const chatBoxMachine = "chat-box-thing";

/** What prepareTarget answers for the chat Box; the local pi-env never reads it, the gate reads its user. */
const chatBoxTarget = {
	host: "gateway.cubicle.test",
	user: boxId,
	knownHostsFile: "-",
	hostKeyAlias: "-",
	revision: 1,
};

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) {
		await cleanup();
	}
});

/** A relay on a fake Cubicle's chat Box in `state`, whose channels start this machine's pi-env in place of ssh. */
async function relayOnChatBox({
	state,
	graceMs,
	checkMs,
}: {
	state: "running" | "paused";
	graceMs?: number;
	checkMs?: number;
}) {
	const fake = await fakeCubicle({ connection, boxes: [{ id: boxId, name: "chat-box", size: "small", state }] });
	const client = new Cubicle({ apiUrl: fake.url, apiKey: fake.apiKey, org });
	const daemons: Daemon[] = [];
	const piEnv = piEnvDaemons().local;

	assert.ok(piEnv, "this machine has a pi-env daemon to stand in for the Box's");

	const localPiEnv: RelayOpen = async (_target, token) => {
		const daemon = spawn(piEnv, ["serve", "--token", token], {
			stdio: ["pipe", "pipe", "ignore"],
		});

		daemons.push(daemon);

		return daemon;
	};

	const relay = await boxRelay(
		gatedOpen(wakeGate(), (use) => use(client), localPiEnv),
		graceMs,
		checkMs,
	);

	cleanups.push(() => fake.close());
	cleanups.push(() => relay.close());

	const connect = (ticket: string) => {
		const relayedConnection = new Connection({ transport: relayed(relay.socket, ticket) });
		cleanups.push(() => relayedConnection.close());

		return relayedConnection;
	};

	return { fake, relay, daemons, connect };
}

test("given two references of the server to a running Box, both share one ticket, whose channel reaches pi-env", async () => {
	const { relay, daemons, connect } = await relayOnChatBox({ state: "running" });

	const keeperTicket = relay.take("server", chatBoxMachine, chatBoxTarget);
	const secondReferenceTicket = relay.take("server", chatBoxMachine, chatBoxTarget);
	const { protocol } = await connect(keeperTicket).info();

	const piEnvProtocol = 1;
	assert.deepEqual(
		{ sameTicket: keeperTicket === secondReferenceTicket, protocol, daemonsStarted: daemons.length },
		{ sameTicket: true, protocol: piEnvProtocol, daemonsStarted: 1 },
	);
});

test("given the last reference dropped, the ticket opens within the grace, then is revoked and its channel closed", async () => {
	const graceMs = 300;
	const { relay, daemons, connect } = await relayOnChatBox({ state: "running", graceMs });
	const ticket = relay.take("server", chatBoxMachine, chatBoxTarget);
	await connect(ticket).info();

	relay.drop(ticket);
	await connect(ticket).info();
	const [daemonOfFirstChannel] = daemons;
	assert.ok(daemonOfFirstChannel);
	// The revoke closes the ticket's channels, which stops their daemons.
	await once(daemonOfFirstChannel, "exit");

	await assert.rejects(connect(ticket).info(), /this relay ticket was revoked/);
	assert.deepEqual({ daemonsStarted: daemons.length }, { daemonsStarted: 2 });
});

test("given the Box paused and nobody asked to wake it, a channel is refused and the Box isn't started", async () => {
	const { fake, relay, daemons, connect } = await relayOnChatBox({ state: "paused" });
	const ticket = relay.take("server", chatBoxMachine, chatBoxTarget);

	await assert.rejects(connect(ticket).info(), /is paused and nobody asked to wake it/);

	assert.deepEqual({ starts: fake.starts, daemonsStarted: daemons.length }, { starts: [], daemonsStarted: 0 });
});

/** A chat session's worker, which holds its own ticket for the chat Box. */
const workerHolder = "workspace-1 session-1";

test("given a worker whose chat lost access to the Box, its next channel is refused though it still holds a reference", async () => {
	const { relay, daemons, connect } = await relayOnChatBox({ state: "running" });
	const ticket = relay.take(workerHolder, chatBoxMachine, chatBoxTarget, async () => false);

	await assert.rejects(connect(ticket).info(), /this relay ticket was revoked/);

	assert.deepEqual({ daemonsStarted: daemons.length }, { daemonsStarted: 0 });
});

test("given a worker's open channel, losing access revokes its ticket at the next check and closes the channel", async () => {
	const checkMs = 100;
	const { relay, daemons, connect } = await relayOnChatBox({ state: "running", checkMs });
	let chatMayWork = true;
	const ticket = relay.take(workerHolder, chatBoxMachine, chatBoxTarget, async () => chatMayWork);
	await connect(ticket).info();

	const [daemonOfOpenChannel] = daemons;
	assert.ok(daemonOfOpenChannel);

	chatMayWork = false;
	// The revoke closes the ticket's channels, which stops their daemons.
	await once(daemonOfOpenChannel, "exit");

	await assert.rejects(connect(ticket).info(), /this relay ticket was revoked/);
	assert.deepEqual({ daemonsStarted: daemons.length }, { daemonsStarted: 1 });
});

// A chat worker's kept pi-env connection to its Box starts again only through the wake gate, as the server's own
// lookup does, so a lost connection can't wake a Box a person or the loop just paused. It gives back every ticket
// reference it takes, so a closed worker's ticket ends.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { afterEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Cubicle } from "@cubicle-hq/sdk";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
	Connection,
	connectionFetch,
	openProcess,
	piEnvDaemons,
	RemoteExecutionEnv,
} from "@earendil-works/pi-roam/v1/worker";
import { CubicleBox } from "../src/contract.ts";
import { wakeGate } from "../src/server/gate.ts";
import { boxRelay, type Daemon, gatedOpen, type RelayOpen } from "../src/server/relay.ts";
import { messageOf } from "../src/shared/fits.ts";
import { relayed } from "../src/shared/relayed.ts";
import { BoxConnections } from "../src/worker/host-connections.ts";
import { fakeCubicle } from "./fake-cubicle.ts";
import { unusedTarget } from "./runner-cases.ts";

const org = "acme";

const connection = { id: "connection-1", applicationId: "pi-roam", org: { name: org }, permissions: ["boxes:connect"] };

// A UUID, since the SDK reads any other reference as a Box name in the org.
const boxId = "66666666-6666-4666-8666-666666666666";

const workspace = ids.workspace("workspace-1");

const chatBox = ids.thing(boxId, CubicleBox);

const repoFolder = { machine: chatBox, folder: "/home/cubicle/repo" };

const chatSessionHolder = "workspace-1 session-1";

/** The target the server hands out; the stand-in daemon never reads it. */
const chatBoxTarget = { ...unusedTarget, user: boxId, revision: 1 };

let cubicle: Awaited<ReturnType<typeof fakeCubicle>> | undefined;

let worker: BoxConnections | undefined;

let relay: Awaited<ReturnType<typeof boxRelay>> | undefined;

afterEach(async () => {
	worker?.close();
	await relay?.close();
	await cubicle?.close();
});

/** Each ssh the relay opens to the Box, as this machine's pi-env daemon; `drop` ends the latest. */
function boxDaemon() {
	const opened: Daemon[] = [];
	const piEnv = piEnvDaemons().local;
	assert.ok(piEnv, "this machine has a pi-env daemon to stand in for the Box's");

	const open: RelayOpen = async (_target, token) => {
		const daemon = spawn(piEnv, ["serve", "--token", token], { stdio: ["pipe", "pipe", "ignore"] });
		opened.push(daemon);

		return daemon;
	};

	const drop = async () => {
		const [latest] = opened.slice(-1);
		assert.ok(latest);
		latest.kill();
		await once(latest, "exit");
		// A request sent before the worker's channel reads the close fails as lost, as it would on a real Box.
		const workerSeesChannelClosedMs = 100;
		await delay(workerSeesChannelClosedMs);
	};

	return { opened, open, drop };
}

/**
 * A chat worker holding an env on a running Box of a fake Cubicle, through a relay that admits each channel at the gate;
 * its lookup asks the gate and takes the session's ticket, as the server's does.
 */
async function workerOnRunningBox({ graceMs }: { graceMs?: number } = {}) {
	const chatBoxRunning = { id: boxId, name: "chat-box", size: "small", state: "running" };
	cubicle = await fakeCubicle({ connection, boxes: [chatBoxRunning] });
	const client = new Cubicle({ apiUrl: cubicle.url, apiKey: cubicle.apiKey, org });
	const gate = wakeGate();
	const daemon = boxDaemon();
	const chatBoxRelay = await boxRelay(
		gatedOpen(gate, (use) => use(client), daemon.open),
		graceMs,
	);
	const taken: string[] = [];
	relay = chatBoxRelay;

	worker = new BoxConnections({
		lookup: async () => {
			await gate.admit(client, boxId);
			const ticket = chatBoxRelay.take(chatSessionHolder, chatBox, chatBoxTarget);
			taken.push(ticket);

			return { socket: chatBoxRelay.socket, ticket, revision: chatBoxTarget.revision };
		},
		drop: async (_machine, _workspace, ticket) => chatBoxRelay.drop(ticket),
		RemoteExecutionEnv,
		openProcess,
		connectionFetch,
	});
	const env = await worker.env(chatBox, workspace, repoFolder, BACKGROUND_CONTEXT);
	const readTmpFolder = () => env.exists(tmpdir(), BACKGROUND_CONTEXT);

	return { fake: cubicle, gate, daemon, taken, readTmpFolder };
}

/** The person's or loop's Pause: Cubicle pauses the Box, which ends the worker's ssh. */
async function pause({
	fake,
	daemon,
}: {
	fake: Awaited<ReturnType<typeof fakeCubicle>>;
	daemon: ReturnType<typeof boxDaemon>;
}) {
	const [box] = fake.boxes;

	if (box) {
		box.state = "paused";
	}

	await daemon.drop();
}

test("given the worker's connection lost to a Pause, a background request is refused and the Box isn't started", async () => {
	const { fake, daemon, readTmpFolder } = await workerOnRunningBox();
	assert.equal((await readTmpFolder()).ok, true);

	await pause({ fake, daemon });
	const afterPause = await readTmpFolder();

	assert.match(afterPause.ok ? "read" : afterPause.error.message, /is paused and nobody asked to wake it/);
	assert.deepEqual({ starts: fake.starts, sshOpened: daemon.opened.length }, { starts: [], sshOpened: 1 });
});

test("given the worker's connection lost to a Pause, a request after a person's message wakes the Box and reconnects", async () => {
	const { fake, gate, daemon, readTmpFolder } = await workerOnRunningBox();
	assert.equal((await readTmpFolder()).ok, true);

	await pause({ fake, daemon });
	gate.intent(boxId);
	const afterMessage = await readTmpFolder();

	assert.deepEqual(
		{ read: afterMessage.ok, starts: fake.starts, sshOpened: daemon.opened.length },
		{ read: true, starts: [boxId], sshOpened: 2 },
	);
});

test("given three lookups, then the worker closed, its one ticket is revoked once the grace passes", async () => {
	const graceMs = 200;
	const { taken } = await workerOnRunningBox({ graceMs });
	await worker?.info(chatBox, workspace, BACKGROUND_CONTEXT);
	await worker?.info(chatBox, workspace, BACKGROUND_CONTEXT);

	const [ticket] = taken;
	assert.ok(ticket && relay);

	worker?.close();
	const pastTheGraceMs = graceMs * 2;
	await delay(pastTheGraceMs);
	const afterGrace = new Connection({ transport: relayed(relay.socket, ticket) }).info();

	assert.deepEqual(
		{ lookups: taken.length, oneTicket: new Set(taken).size, afterGrace: await afterGrace.catch(messageOf) },
		{ lookups: 3, oneTicket: 1, afterGrace: "cubicle: this relay ticket was revoked" },
	);
});

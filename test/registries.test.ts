// Other plugins' secrets for their services, with a stand-in plugin that contributes both: what a snapshot of a running
// Box does to the secrets.

import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { afterEach, test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { owner, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { CubicleBox } from "../src/contract.ts";
import { type FakeSnapshot, fakeCubicle } from "./fake-cubicle.ts";
import { attachAtPi, stagePlugin, stageStandIn, standInSecret } from "./hooked-pi.ts";

const connection = { id: "connection-1", applicationId: "pi-roam", org: { name: "acme" }, permissions: [] };

// A UUID, since the SDK reads any other reference as a Box name in the org.
const boxId = "55555555-5555-4555-8555-555555555555";

/** What a test opened, closed after it. */
type Opened = { server?: TestServer; cubicle?: { close(): Promise<void> }; staged?: string[] };

const opened: Opened = {};

afterEach(async () => {
	await opened.server?.close(ctx);
	await opened.cubicle?.close();

	for (const dir of opened.staged ?? []) {
		await rm(dir, { recursive: true, force: true });
	}

	delete process.env.CUBICLE_API_URL;
});

/** Names a command the plugin ran on the Box: removing secrets, or writing a service's, whose name comes second last. */
const stepOf = (argv: string[]) =>
	argv.join(" ").includes("shred -u") ? "remove secrets" : `write ${argv.at(-2)}'s secrets`;

/** A Pi with the stand-in and a running Box attached; each command notes how many snapshots were taken before it. */
async function runningBoxWithStandIn() {
	const snapshots: FakeSnapshot[] = [];
	const ran: { step: string; snapshotsBefore: number }[] = [];

	const stdoutOf = (argv: string[]) => {
		ran.push({ step: stepOf(argv), snapshotsBefore: snapshots.length });

		return "";
	};

	const running = { id: boxId, name: "dev", size: "small", state: "running", labels: { "pi-roam": "true" } };
	const fake = await fakeCubicle({ connection, boxes: [running], snapshots, stdoutOf });
	opened.cubicle = fake;
	process.env.CUBICLE_API_URL = fake.url;
	const plugin = await stagePlugin();
	const standIn = await stageStandIn(plugin);
	opened.staged = [plugin, standIn];
	const server = await testServer({ plugins: [plugin, standIn] }, ctx);
	opened.server = server;
	const machine = await attachAtPi(server, { apiKey: fake.apiKey, boxRef: boxId });

	const snapshotOnBoxPage = async (options: { includeMemory?: boolean }) =>
		server.host.root(
			async (c) => {
				const pi = await (await c.get(Things, {})).pi({}, c);
				const { snapshot } = await c.get(CubicleBox.contract, { workspace: pi, thing: machine });
				assert.ok(snapshot);

				return snapshot({ name: "before-upgrade", ...options }, c);
			},
			ctx,
			{ principal: await owner(server, ctx) },
		);

	return { fake, ran, snapshotOnBoxPage };
}

test("given a stand-in's secret, a memory snapshot removes it first and writes it again after, on stdin only", async () => {
	const { fake, ran, snapshotOnBoxPage } = await runningBoxWithStandIn();

	await snapshotOnBoxPage({});

	const stdinFiles = [...fake.files].flatMap(([path, bytes]) => (path.includes("/cubicle-pi-stdin-") ? [bytes] : []));
	const argvHoldsSecret = fake.commands.some((argv) => argv.join(" ").includes(standInSecret.STANDIN_TOKEN));

	assert.deepEqual(
		{ ran, stdinFiles, argvHoldsSecret },
		{
			ran: [
				{ step: "remove secrets", snapshotsBefore: 0 },
				{ step: "write standin-agent's secrets", snapshotsBefore: 1 },
			],
			stdinFiles: ["STANDIN_TOKEN='standin-token-value'\n"],
			argvHoldsSecret: false,
		},
	);
});

test("given a stand-in's secret, a disk-only snapshot runs nothing on the Box", async () => {
	const { fake, ran, snapshotOnBoxPage } = await runningBoxWithStandIn();

	await snapshotOnBoxPage({ includeMemory: false });

	assert.deepEqual({ ran, snapshots: fake.snapshots.length }, { ran: [], snapshots: 1 });
});

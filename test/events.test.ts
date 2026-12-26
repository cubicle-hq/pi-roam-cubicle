// Other plugins' Box event listeners against a fake Cubicle, through a stand-in plugin: what Restore and New Box from
// this tell them, and a listener that refuses a delete keeping the Box at Cubicle and in Pi Roam.

import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { afterEach, test } from "node:test";
import { type Ctx, BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { owner, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { CubicleBox } from "../src/contract.ts";
import { type FakeSnapshot, fakeCubicle } from "./fake-cubicle.ts";
import { attachAtPi, stagePlugin, stageStandIn, standInHeard, standInKeepsBoxNamed } from "./hooked-pi.ts";

const connection = { id: "connection-1", applicationId: "pi-roam", org: { name: "acme" }, permissions: [] };

// A UUID, since the SDK reads any other reference as a Box name in the org.
const boxId = "55555555-5555-4555-8555-555555555555";

/** The machine's name, as attachAtPi gives it. */
const attachedMachineName = "Hooked Box";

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

/** A Pi with the stand-in and a running Box named `name` attached, holding `snapshots`; and its page, as the owner. */
async function boxAtPi({ name, snapshots = [] }: { name: string; snapshots?: FakeSnapshot[] }) {
	const running = { id: boxId, name, size: "small", state: "running", labels: { "pi-roam": "true" } };
	const fake = await fakeCubicle({ connection, boxes: [running], snapshots });
	opened.cubicle = fake;
	process.env.CUBICLE_API_URL = fake.url;
	const plugin = await stagePlugin();
	const standIn = await stageStandIn(plugin);
	opened.staged = [plugin, standIn];
	const server = await testServer({ plugins: [plugin, standIn] }, ctx);
	opened.server = server;
	const machine = await attachAtPi(server, { apiKey: fake.apiKey, boxRef: boxId });
	const principal = await owner(server, ctx);

	const boxPage = async (c: Ctx) =>
		c.get(CubicleBox.contract, { workspace: await (await c.get(Things, {})).pi({}, c), thing: machine });

	const onBoxPage = <T>(use: (page: Awaited<ReturnType<typeof boxPage>>, c: Ctx) => Promise<T>) =>
		server.host.root(async (c) => use(await boxPage(c), c), ctx, { principal });

	const machineName = () =>
		server.host.root(async (c) => (await c.get(Things, {})).nameOf({ thing: machine }, c), ctx);

	return { fake, standIn, onBoxPage, machineName };
}

test("given a Box whose delete the stand-in refuses, Delete on its page fails and the Box stays at Cubicle and in Pi Roam", async () => {
	const { fake, standIn, onBoxPage, machineName } = await boxAtPi({ name: standInKeepsBoxNamed });

	await assert.rejects(
		onBoxPage(async (page, c) => page.deleteRemote?.({}, c)),
		/the stand-in still needs this Box/,
	);

	assert.deepEqual(
		{ heard: await standInHeard(standIn), boxes: fake.boxes.map(({ id }) => id), machineName: await machineName() },
		{ heard: [`beforeDelete ${boxId}`], boxes: [boxId], machineName: attachedMachineName },
	);
});

test("given a Box and its memory snapshot, Restore tells the stand-in restored, and New Box from this tells it fromSnapshot with the new Box", async () => {
	const box = { id: boxId, name: "dev" };
	const beforeChange = { id: "snapshot-1", name: "before-change", includeMemory: true, box, size: "small" };
	const { fake, standIn, onBoxPage } = await boxAtPi({ name: "dev", snapshots: [beforeChange] });

	await onBoxPage(async (page, c) => page.restore?.({ snapshot: beforeChange.id }, c));
	await onBoxPage(async (page, c) => page.newBoxFrom?.({ snapshot: beforeChange.id }, c));
	const newBoxId = fake.made[0]?.id;

	assert.deepEqual(await standInHeard(standIn), [`restored ${boxId}`, `fromSnapshot ${newBoxId}`]);
});

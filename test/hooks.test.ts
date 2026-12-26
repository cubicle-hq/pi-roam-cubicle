// Other plugins' Box hooks against a fake Cubicle, with a stand-in plugin that registers a readiness check: what a wake
// starts, runs on the Box and answers, what reading a Box leaves, who the Box page says holds it awake, what a plugin may
// run on or delete, and its data per Box.

import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { afterEach, test } from "node:test";
import { BACKGROUND_CONTEXT as ctx, type Reference } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { owner, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { CubicleBoxHooks } from "../src/contract.server.ts";
import { CubicleBox } from "../src/contract.ts";
import { CubicleStore, madeRecord } from "../src/server/store.ts";
import { fakeCubicle } from "./fake-cubicle.ts";
import { attachAtPi, stagePlugin, stageStandIn, standInHeard } from "./hooked-pi.ts";

const connection = { id: "connection-1", applicationId: "pi-roam", org: { name: "acme" }, permissions: [] };

// A UUID, since the SDK reads any other reference as a Box name in the org.
const boxId = "44444444-4444-4444-8444-444444444444";

const readyCheck = "standin.ready";

/** The stand-in's manifest name, which it calls the hooks as, and another plugin's. */
const standInPlugin = "test.standin";

const otherPlugin = "other.plugin";

const readyCommand = ["test", "-e", "/run/standin/ready"];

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

/** A Pi with a paused Box attached, the stand-in's command exiting as `exitCodeOf` says, and a call to the hooks. */
async function pausedBoxAtPi({ exitCodeOf }: Pick<Parameters<typeof fakeCubicle>[0], "exitCodeOf"> = {}) {
	const paused = { id: boxId, name: "dev", size: "small", state: "paused", labels: { "pi-roam": "true" } };
	const fake = await fakeCubicle({ connection, boxes: [paused], exitCodeOf });
	opened.cubicle = fake;
	process.env.CUBICLE_API_URL = fake.url;
	const plugin = await stagePlugin();
	const standIn = await stageStandIn(plugin, { readyCheck, readyCommand });
	opened.staged = [plugin, standIn];
	const server = await testServer({ plugins: [plugin, standIn] }, ctx);
	opened.server = server;

	const machine = await attachAtPi(server, { apiKey: fake.apiKey, boxRef: boxId });

	const asOtherPlugin = <T>(
		use: (hooks: Reference<typeof CubicleBoxHooks>) => Promise<T>,
		{ caller = standInPlugin }: { caller?: string } = {},
	) => server.host.root(async (c) => use(await c.get(CubicleBoxHooks, { caller })), ctx);

	const asStore = <T>(use: (store: Reference<typeof CubicleStore>) => Promise<T>) =>
		server.host.root(async (c) => use(await c.get(CubicleStore, {})), ctx);

	const machineName = () =>
		server.host.root(async (c) => (await c.get(Things, {})).nameOf({ thing: machine }, c), ctx);

	// The made record a pool make (slice 38) writes for plugin `owner`.
	const madeFor = ({ owner }: { owner: string }) =>
		asStore((store) => {
			const made = { ...madeRecord({ boxId, org: connection.org.name, project: "", thing: machine }), owner };

			return store.setMade({ key: "pool-standin-1", made }, ctx);
		});

	const holdersOnBoxPage = async () =>
		server.host.root(
			async (c) => {
				const pi = await (await c.get(Things, {})).pi({}, c);
				const { awakeHolders } = await c.get(CubicleBox.contract, { workspace: pi, thing: machine });
				assert.ok(awakeHolders);

				return awakeHolders({}, c);
			},
			ctx,
			{ principal: await owner(server, ctx) },
		);

	return { fake, machine, standIn, asOtherPlugin, asStore, madeFor, machineName, holdersOnBoxPage };
}

test("given a paused Box, another plugin's wake starts it once and answers it running", async () => {
	const { fake, machine, asOtherPlugin } = await pausedBoxAtPi();

	const view = await asOtherPlugin((hooks) => hooks.wake({ box: machine }, ctx));

	assert.deepEqual(
		{ view, starts: fake.starts },
		{ view: { box: machine, boxId, name: "dev", state: "running", size: "small" }, starts: [boxId] },
	);
});

test("given a check that passes on its second try, wake runs it twice and answers the Box running", async () => {
	// The check's command exits 1 (not ready), then 0 (ready).
	const notReadyThenReady = [1, 0];
	const { fake, machine, asOtherPlugin } = await pausedBoxAtPi({ exitCodeOf: () => notReadyThenReady.shift() ?? 0 });

	const view = await asOtherPlugin((hooks) => hooks.wake({ box: machine, ready: readyCheck }, ctx));

	assert.deepEqual(
		{ state: view.state, starts: fake.starts, ran: fake.commands },
		{ state: "running", starts: [boxId], ran: [readyCommand, readyCommand] },
	);
});

test("given a check no plugin registered, wake refuses and leaves the Box paused", async () => {
	const { fake, machine, asOtherPlugin } = await pausedBoxAtPi();

	await assert.rejects(
		asOtherPlugin((hooks) => hooks.wake({ box: machine, ready: "standin.unknown" }, ctx)),
		/no plugin registered the readiness check standin.unknown/,
	);
	assert.deepEqual({ starts: fake.starts, state: fake.boxes[0]?.state }, { starts: [], state: "paused" });
});

test("given a paused Box, boxView answers it paused and starts nothing", async () => {
	const { fake, machine, asOtherPlugin } = await pausedBoxAtPi();

	const view = await asOtherPlugin((hooks) => hooks.boxView({ box: machine }, ctx));

	assert.deepEqual(
		{ view, starts: fake.starts },
		{ view: { box: machine, boxId, name: "dev", state: "paused", size: "small" }, starts: [] },
	);
});

test("given another plugin's 10-minute lease, the Box page names that plugin until then, and none once it's released", async () => {
	const { fake, machine, asOtherPlugin, holdersOnBoxPage } = await pausedBoxAtPi();
	const tenMinutesInSeconds = 600;
	const takenAt = Date.now();

	const { lease } = await asOtherPlugin((hooks) =>
		hooks.keepAwake({ box: machine, seconds: tenMinutesInSeconds }, ctx),
	);

	const [heldBy] = await holdersOnBoxPage();

	assert.ok(heldBy);
	const secondsHeld = Math.round((Date.parse(heldBy.until) - takenAt) / 1000);
	await asOtherPlugin((hooks) => hooks.releaseLease({ lease }, ctx));

	assert.deepEqual(
		{ holder: heldBy.holder, secondsHeld, holdersAfterRelease: await holdersOnBoxPage(), starts: fake.starts },
		{ holder: "test.standin", secondsHeld: 600, holdersAfterRelease: [], starts: [] },
	);
});

test("given a released lease, renewLease refuses and says to take a new one", async () => {
	const { machine, asOtherPlugin } = await pausedBoxAtPi();
	const halfAMinuteInSeconds = 30;

	const { lease } = await asOtherPlugin((hooks) =>
		hooks.keepAwake({ box: machine, seconds: halfAMinuteInSeconds }, ctx),
	);

	await asOtherPlugin((hooks) => hooks.releaseLease({ lease }, ctx));

	await assert.rejects(
		asOtherPlugin((hooks) => hooks.renewLease({ lease }, ctx)),
		/has ended; take a new one with keepAwake/,
	);
});

test("given a Box the stand-in made, its run wakes the Box and answers the command's exit code", async () => {
	const lsExitCode = 3;
	const { fake, machine, asOtherPlugin, madeFor } = await pausedBoxAtPi({ exitCodeOf: () => lsExitCode });
	const listHome = ["ls", "/home/cubicle"];
	await madeFor({ owner: standInPlugin });

	const result = await asOtherPlugin((hooks) => hooks.run({ box: machine, argv: listHome }, ctx));

	assert.deepEqual(
		{ exitCode: result.exitCode, starts: fake.starts, ran: fake.commands },
		{ exitCode: lsExitCode, starts: [boxId], ran: [listHome] },
	);
});

test("given a Box another plugin made, the stand-in's run and deleteBox refuse, and the Box stays paused at Cubicle", async () => {
	const { fake, machine, asOtherPlugin, madeFor } = await pausedBoxAtPi();
	await madeFor({ owner: otherPlugin });

	await assert.rejects(
		asOtherPlugin((hooks) => hooks.run({ box: machine, argv: ["true"] }, ctx)),
		/test.standin didn't make box/,
	);
	await assert.rejects(
		asOtherPlugin((hooks) => hooks.deleteBox({ box: machine }, ctx)),
		/didn't make box/,
	);
	assert.deepEqual(
		{ boxes: fake.boxes.map(({ id, state }) => ({ id, state })), ran: fake.commands },
		{ boxes: [{ id: boxId, state: "paused" }], ran: [] },
	);
});

test("given data the stand-in set for a Box, it reads it back and another plugin reads none", async () => {
	const { machine, asOtherPlugin } = await pausedBoxAtPi();
	const standInData = '{"session":"standin-1"}';

	await asOtherPlugin((hooks) => hooks.setBoxData({ box: machine, value: standInData }, ctx));

	assert.deepEqual(
		{
			standIn: await asOtherPlugin((hooks) => hooks.boxData({ box: machine }, ctx)),
			other: await asOtherPlugin((hooks) => hooks.boxData({ box: machine }, ctx), { caller: otherPlugin }),
		},
		{ standIn: standInData, other: "" },
	);
});

test("given a Box the stand-in made, with its data, deleteBox asks its listener, then removes the Box, the thing and the data", async () => {
	const { fake, machine, standIn, asOtherPlugin, asStore, madeFor, machineName } = await pausedBoxAtPi();
	await madeFor({ owner: standInPlugin });
	const standInData = "standin-session";
	await asOtherPlugin((hooks) => hooks.setBoxData({ box: machine, value: standInData }, ctx));

	await asOtherPlugin((hooks) => hooks.deleteBox({ box: machine }, ctx));

	assert.deepEqual(
		{
			heard: await standInHeard(standIn),
			boxes: fake.boxes,
			machineName: await machineName(),
			data: await asStore((store) => store.boxData.get(`${machine}/test.standin`, ctx)),
		},
		{ heard: [`beforeDelete ${boxId}`], boxes: [], machineName: null, data: undefined },
	);
});

// Live Box hooks: a stand-in plugin wakes a memory-paused Box through the hooks and waits for its own readiness check,
// a made Box another plugin's lease held awake pauses one lease length after the last renewal, and a stand-in's listener
// that refuses a delete keeps the Box at Cubicle, and a plugin runs a command on a Box it made.

import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { ids, owner, testServer } from "@earendil-works/pi-roam/v1/testing";
import { CubicleBoxHooks } from "../../src/contract.server.ts";
import { CubicleBox } from "../../src/contract.ts";
import { wakeGate } from "../../src/server/gate.ts";
import { idleClocks } from "../../src/server/leases.ts";
import { pauseIdle } from "../../src/server/loop.ts";
import { CubicleStore, madeRecord } from "../../src/server/store.ts";
import { messageOf } from "../../src/shared/fits.ts";
import { memoryRecords } from "../fake-cubicle.ts";
import { attachAtPi, stagePlugin, stageStandIn, standInKeepsBoxNamed } from "../hooked-pi.ts";
import { cubicle, liveKey, liveLabels, liveRun, runner } from "./live.ts";

const readyCheck = "standin.home";

const tenSeconds = 10_000;

const minute = 60_000;

// live.ts deletes this run's Boxes when the file ends.
test("given a memory-paused Box, a stand-in's wake answers it running and ready within 10 s", async (t) => {
	// Carries pi-roam already, so attaching doesn't replace the labels live.ts cleans up by.
	const labels = { ...liveLabels, "pi-roam": "true" };
	const box = await cubicle.boxes.create({ size: "small", baseImage: "debian-cloud", labels });

	await cubicle.boxes.pause(box.id, { includeMemory: true });
	const plugin = await stagePlugin();
	const standIn = await stageStandIn(plugin, { readyCheck, readyCommand: ["test", "-d", "/home/cubicle"] });
	const server = await testServer({ plugins: [plugin, standIn] }, ctx);

	try {
		const machine = await attachAtPi(server, { apiKey: liveKey.apiKey, boxRef: box.id });
		const wakeStartedAt = Date.now();

		const view = await server.host.root(
			async (c) =>
				(await c.get(CubicleBoxHooks, { caller: "test.standin" })).wake({ box: machine, ready: readyCheck }, c),
			ctx,
		);

		const wakeMs = Date.now() - wakeStartedAt;
		t.diagnostic(`woken and ready in ${wakeMs} ms; Cubicle reads ${view.state}`);

		assert.deepEqual(
			{ state: view.state, readyInTime: wakeMs < tenSeconds },
			{ state: "running", readyInTime: true },
		);
	} finally {
		await server.close(ctx);

		for (const dir of [plugin, standIn]) {
			await rm(dir, { recursive: true, force: true });
		}
	}
});

test("given a made Box under a 10-minute lease renewed at 4 minutes, it runs at 13 minutes and is paused at 15", async () => {
	const madeKey = `${liveRun}-leased`;
	// This run's ID stands in for the Pi's install ID, so the loop sees no other Box.
	const labels = { ...liveLabels, "pi-roam-made": liveRun, "pi-roam-key": madeKey };
	const box = await cubicle.boxes.create({ size: "small", baseImage: "debian-cloud", labels });
	const clock = { now: 0 };
	const clocks = idleClocks({ agentMs: 5 * minute, personMs: 20 * minute }, () => clock.now);
	const record = madeRecord({ boxId: box.id, org: "", project: "", thing: ids.thing("leased-box", CubicleBox) });
	const statesSeen: string[] = [];

	const tick = () =>
		pauseIdle({
			client: cubicle,
			runner,
			installId: liveRun,
			clocks,
			gate: wakeGate(() => clock.now),
			records: memoryRecords({ [madeKey]: record }).records,
			saw: async (_machine, seen) => void statesSeen.push(seen.state),
			refusals: new Map(),
		});

	clocks.hold(box.id, "standin-lease", 10 * minute, "test.standin");
	await tick();
	clock.now += 4 * minute;
	clocks.renew("standin-lease");
	clock.now += 9 * minute;
	await tick();
	clock.now += 2 * minute;
	await tick();

	assert.deepEqual(statesSeen, ["running", "running", "paused"]);
	assert.equal((await cubicle.boxes.get(box.id)).state, "paused");
});

test("given a Box the stand-in's listener refuses to delete, Delete on its page fails and the Box stays at Cubicle", async (t) => {
	const labels = { ...liveLabels, "pi-roam": "true" };
	const box = await cubicle.boxes.create({ name: `${standInKeepsBoxNamed}-${liveRun}`, size: "small", labels });
	const plugin = await stagePlugin();
	const standIn = await stageStandIn(plugin);
	const server = await testServer({ plugins: [plugin, standIn] }, ctx);

	try {
		const machine = await attachAtPi(server, { apiKey: liveKey.apiKey, boxRef: box.id });

		const answer = await server.host.root(
			async (c) => {
				const workspace = await (await c.get(Things, {})).pi({}, c);
				const { deleteRemote } = await c.get(CubicleBox.contract, { workspace, thing: machine });

				return deleteRemote?.({}, c).then(() => "deleted", messageOf);
			},
			ctx,
			{ principal: await owner(server, ctx) },
		);

		const state = (await cubicle.boxes.get(box.id)).state;
		t.diagnostic(`Delete answered "${answer}"; Cubicle reads ${state}`);

		assert.deepEqual(
			{ answer, deleting: state === "deleting" },
			{ answer: "the stand-in still needs this Box", deleting: false },
		);
	} finally {
		await server.close(ctx);

		for (const dir of [plugin, standIn]) {
			await rm(dir, { recursive: true, force: true });
		}
	}
});

test("given a Box the stand-in made, its run answers the Box's host name", async (t) => {
	const labels = { ...liveLabels, "pi-roam": "true" };
	const box = await cubicle.boxes.create({ size: "small", baseImage: "debian-cloud", labels });
	const plugin = await stagePlugin();
	const standIn = await stageStandIn(plugin);
	const server = await testServer({ plugins: [plugin, standIn] }, ctx);

	try {
		const machine = await attachAtPi(server, { apiKey: liveKey.apiKey, boxRef: box.id });
		const made = { ...madeRecord({ boxId: box.id, org: "", project: "", thing: machine }), owner: "test.standin" };

		const result = await server.host.root(async (c) => {
			await (await c.get(CubicleStore, {})).setMade({ key: `${liveRun}-owned`, made }, c);

			return (await c.get(CubicleBoxHooks, { caller: "test.standin" })).run({ box: machine, argv: ["hostname"] }, c);
		}, ctx);

		// The same command through the suite's own runner, as the plugin's isn't in the way.
		const hostName = (await runner.run(box.id, { argv: ["hostname"], timeoutSeconds: 30 })).stdout;
		t.diagnostic(`run answered ${result.exitCode}: ${result.stdout.trim()}`);

		assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout }, { exitCode: 0, stdout: hostName });
	} finally {
		await server.close(ctx);

		for (const dir of [plugin, standIn]) {
			await rm(dir, { recursive: true, force: true });
		}
	}
});

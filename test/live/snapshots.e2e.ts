// Live Restore and New Box from this: a Box's own disk snapshot goes back onto it in place, and a memory snapshot makes
// a new Box at the snapshot's size with its source's Environment.

import assert from "node:assert/strict";
import { test } from "node:test";
import { restoreSnapshot } from "../../src/server/api.ts";
import { copy } from "../../src/server/boxes.ts";
import { run, tryIt } from "../../src/server/on-box.ts";
import { memoryRecords } from "../fake-cubicle.ts";
import { cubicle, liveBoxes, liveLabels, liveRun, runner } from "./live.ts";

// live.ts deletes this run's Boxes and its snapshots, named liveRun, when the file ends.
test("given a disk snapshot of a running Box, Restore brings back a file deleted since, and the Box runs", async (t) => {
	const marker = "/home/cubicle/before-change";
	const commandLimitSeconds = 30;
	const box = await cubicle.boxes.create({ size: "small", baseImage: "debian-cloud", labels: liveLabels });
	await run(runner, box.id, ["touch", marker], commandLimitSeconds);
	const snapshot = await cubicle.boxes.snapshot(box.id, liveRun, { includeMemory: false });
	await run(runner, box.id, ["rm", marker], commandLimitSeconds);
	const restoredAt = Date.now();

	const restored = await restoreSnapshot(cubicle, box.id, snapshot.id);
	t.diagnostic(`restore took ${Date.now() - restoredAt} ms`);
	const markerBack = await tryIt(runner, box.id, `test -f ${marker}`);

	assert.deepEqual({ state: restored.state, exitCode: markerBack.exitCode }, { state: "running", exitCode: 0 });
});

test("given a memory snapshot of a small Box with an Environment, New Box from this runs a small Box with that Environment", async (t) => {
	const environment = `pi-roam-live-${liveRun}`;
	await cubicle.environments.create(environment);
	const small = { size: "small", baseImage: "debian-cloud", labels: liveLabels } as const;
	const source = await cubicle.boxes.create({ ...small, environment });
	const snapshot = await cubicle.boxes.snapshot(source.id, liveRun, { includeMemory: true });

	try {
		const { records } = memoryRecords();
		const made = { records, key: `${liveRun}-copy`, labels: liveLabels, thing: "" };
		const copied = await copy({ ...made, client: cubicle, snapshot: snapshot.id });
		t.diagnostic(`copy ${copied.name}: ${copied.state}, ${copied.size}, environment ${copied.environment}`);

		assert.deepEqual(
			{ memory: snapshot.memorySaved, state: copied.state, size: copied.size, environment: copied.environment },
			{ memory: true, state: "running", size: "small", environment },
		);
	} finally {
		// An Environment can't go while a Box uses it; live.ts deletes the Boxes when the file ends.
		for (const box of await liveBoxes()) {
			await cubicle.boxes.update(box.id, { environment: null });
		}

		await cubicle.environments.delete(environment);
	}
});

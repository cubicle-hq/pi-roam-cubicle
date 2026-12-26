// Live Reset: a fresh Box from the snapshot replaces a made Box under the same thing, and the old Box goes.

import assert from "node:assert/strict";
import { test } from "node:test";
import { make, nextKey, reset } from "../../src/server/boxes.ts";
import { memoryRecords } from "../fake-cubicle.ts";
import { cubicle, liveBoxes, liveLabels, liveRun } from "./live.ts";

// live.ts deletes this run's Boxes and its snapshot, named liveRun, when the file ends.
test("given a Box made from a snapshot, Reset swaps in a running Box with a new ID within 30 s, and the old Box is gone", async (t) => {
	const resetLimitMs = 30_000;
	const small = { size: "small", baseImage: "debian-cloud", labels: liveLabels } as const;
	const builder = await cubicle.boxes.create(small);
	const snapshot = (await cubicle.boxes.snapshot(builder.id, liveRun, { includeMemory: false })).id;
	const { saved, records } = memoryRecords();
	const record = { project: "live-project", thing: "live-box-thing" };
	const firstKey = `chat-${liveRun}-1`;
	const spec = { key: firstKey, snapshot, size: "small", environment: "", labels: liveLabels } as const;
	const old = await make({ client: cubicle, records, record, spec });
	const oldRecord = saved.get(firstKey);
	assert.ok(oldRecord);
	const swapped: string[] = [];
	const resetAt = Date.now();

	const fresh = await reset({
		client: cubicle,
		records,
		record,
		spec: { ...spec, key: nextKey(firstKey) },
		old: { key: firstKey, record: oldRecord },
		swap: async ({ id }) => void swapped.push(id),
	});

	const resetMs = Date.now() - resetAt;
	t.diagnostic(`reset took ${resetMs} ms: ${old.id} → ${fresh.id} (${fresh.state})`);

	assert.deepEqual(
		{
			state: fresh.state,
			newId: fresh.id !== old.id,
			swapped,
			underLimit: resetMs < resetLimitMs,
			left: (await liveBoxes()).map(({ id }) => id).sort(),
			oldRecordBoxId: saved.get(firstKey)?.boxId,
		},
		{
			state: "running",
			newId: true,
			swapped: [fresh.id],
			underLimit: true,
			left: [builder.id, fresh.id].sort(),
			oldRecordBoxId: "",
		},
	);
});

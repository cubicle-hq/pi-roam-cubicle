// Live make from a snapshot: the same key twice gives one Box, and a failure after the Box exists deletes it.

import assert from "node:assert/strict";
import { before, test } from "node:test";
import { make } from "../../src/server/boxes.ts";
import type { StoredMade } from "../../src/server/store.ts";
import { cubicle, liveLabels, liveRun } from "./live.ts";

const saved = new Map<string, StoredMade>();

const records = {
	get: async (key: string) => saved.get(key),
	set: async (key: string, made: StoredMade) => {
		saved.set(key, made);
	},
	retire: async (key: string) => {
		saved.delete(key);
	},
};

const record = { project: "live-project", thing: "live-box-thing" };

let snapshot = "";

/** The IDs of this run's Boxes made under `key`. */
async function madeUnder(key: string) {
	const ids: string[] = [];

	for await (const box of cubicle.boxes.list({ labels: { ...liveLabels, "pi-roam-key": key } })) {
		ids.push(box.id);
	}

	return ids;
}

// live.ts deletes this run's Boxes and its snapshot, named after the run, when the file ends.
before(async () => {
	const source = await cubicle.boxes.create({ size: "small", baseImage: "debian-cloud", labels: liveLabels });
	snapshot = (await cubicle.boxes.snapshot(source.id, liveRun, { includeMemory: false })).id;
});

test("given the same key twice, both makes return one Box, made from the snapshot with the 30-minute backstop", async () => {
	const backstopSeconds = 1800;
	const key = `${liveRun}-same`;
	const spec = { key, snapshot, size: "small", environment: "", labels: liveLabels } as const;
	const first = await make({ client: cubicle, records, record, spec });
	const second = await make({ client: cubicle, records, record, spec });

	assert.deepEqual(
		{ id: second.id, from: first.sourceSnapshotId, pauseOnIdleSeconds: first.pauseOnIdleSeconds },
		{ id: first.id, from: snapshot, pauseOnIdleSeconds: backstopSeconds },
	);
	assert.deepEqual(await madeUnder(key), [first.id]);
});

test("given an Environment the org doesn't have, make throws, and its Box and record are gone", async () => {
	const key = `${liveRun}-failing`;
	const spec = { key, snapshot, size: "small", environment: `${liveRun}-missing`, labels: liveLabels } as const;

	await assert.rejects(make({ client: cubicle, records, record, spec }));
	assert.deepEqual({ boxes: await madeUnder(key), recorded: saved.has(key) }, { boxes: [], recorded: false });
});

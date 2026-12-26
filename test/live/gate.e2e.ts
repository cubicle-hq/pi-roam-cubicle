// Live wake gate: a paused Box stays paused when nobody asked to wake it, and starts after an intent.

import assert from "node:assert/strict";
import { test } from "node:test";
import { setInterval } from "node:timers/promises";
import { wakeGate } from "../../src/server/gate.ts";
import { cubicle, liveLabels } from "./live.ts";

const oneMinute = 60_000;

const tenSeconds = 10_000;

/** Box `boxId`'s state at each read, every ten seconds for a minute. */
async function statesOverAMinute(boxId: string) {
	const states: string[] = [];
	const minuteOver = AbortSignal.timeout(oneMinute);

	try {
		for await (const _ of setInterval(tenSeconds, undefined, { signal: minuteOver })) {
			states.push((await cubicle.boxes.get(boxId, { signal: minuteOver })).state);
		}
	} catch (error) {
		if (!minuteOver.aborted) {
			throw error;
		}
	}

	return new Set(states);
}

// live.ts deletes this run's Boxes when the file ends.
test("given a paused Box, admit without an intent leaves it paused for a minute, and admit after one starts it", async () => {
	const box = await cubicle.boxes.create({ size: "small", baseImage: "debian-cloud", labels: liveLabels });
	await cubicle.boxes.pause(box.id, { includeMemory: true });
	const gate = wakeGate();

	await assert.rejects(gate.admit(cubicle, box.id), /is paused and nobody asked to wake it/);
	assert.deepEqual(await statesOverAMinute(box.id), new Set(["paused"]));

	gate.intent(box.id);
	assert.equal((await gate.admit(cubicle, box.id)).state, "running");
});

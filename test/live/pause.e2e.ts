// Live pause loop: an idle made Box pauses with memory at a tick past both windows, and later ticks leave it paused.

import assert from "node:assert/strict";
import { test } from "node:test";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { CubicleBox } from "../../src/contract.ts";
import { wakeGate } from "../../src/server/gate.ts";
import { idleClocks } from "../../src/server/leases.ts";
import { pauseIdle } from "../../src/server/loop.ts";
import { madeRecord } from "../../src/server/store.ts";
import { memoryRecords } from "../fake-cubicle.ts";
import { cubicle, liveLabels, liveRun, runner } from "./live.ts";

const minute = 60_000;

const madeKey = `${liveRun}-chat`;

const chatMachine = ids.thing("chat-box-thing", CubicleBox);

// live.ts deletes this run's Boxes when the file ends.
test("given a made Box idle past both windows, a tick pauses it with memory, and two more ticks leave it paused", async () => {
	// This run's ID stands in for the Pi's install ID, so the loop sees no other Box.
	const labels = { ...liveLabels, "pi-roam-made": liveRun, "pi-roam-key": madeKey };
	const box = await cubicle.boxes.create({ size: "small", baseImage: "debian-cloud", labels });
	const clock = { now: 0 };
	const clocks = idleClocks({ agentMs: 5 * minute, personMs: 20 * minute }, () => clock.now);
	const statesSeen: string[] = [];

	const tick = () =>
		pauseIdle({
			client: cubicle,
			runner,
			installId: liveRun,
			clocks,
			gate: wakeGate(() => clock.now),
			records: memoryRecords({ [madeKey]: madeRecord({ boxId: box.id, org: "", project: "", thing: chatMachine }) })
				.records,
			saw: async (_machine, seen) => void statesSeen.push(seen.state),
			refusals: new Map(),
		});

	await tick();
	clock.now += 21 * minute;
	await tick();
	await tick();
	await tick();

	assert.deepEqual(statesSeen, ["running", "paused", "paused", "paused"]);
	const { state, memorySaved } = await cubicle.boxes.get(box.id);
	assert.deepEqual({ state, memorySaved }, { state: "paused", memorySaved: true });
});

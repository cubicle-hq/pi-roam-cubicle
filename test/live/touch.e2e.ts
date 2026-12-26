// Live touch: a tick over a Box kept awake, whose last activity looks 11 minutes old, runs `true` on it, and Cubicle
// moves the Box's lastActivityAt forward, so its 30-minute backstop doesn't fire mid-run (R2.2).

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
test("given a made Box kept awake whose last activity is 11 minutes old to the loop, a tick moves its lastActivityAt forward", async () => {
	const labels = { ...liveLabels, "pi-roam-made": liveRun, "pi-roam-key": madeKey };
	const box = await cubicle.boxes.create({ size: "small", baseImage: "debian-cloud", labels });
	const before = (await cubicle.boxes.get(box.id)).lastActivityAt;
	// The loop's clock runs 11 minutes ahead; its first sight of the Box counts as the agent's work, so it keeps it awake.
	const now = () => Date.now() + 11 * minute;

	await pauseIdle({
		client: cubicle,
		runner,
		installId: liveRun,
		clocks: idleClocks({ agentMs: 5 * minute, personMs: 20 * minute }, now),
		gate: wakeGate(now),
		records: memoryRecords({ [madeKey]: madeRecord({ boxId: box.id, org: "", project: "", thing: chatMachine }) })
			.records,
		saw: async () => {},
		refusals: new Map(),
		now,
	});

	const after = (await cubicle.boxes.get(box.id)).lastActivityAt;
	assert.ok(before !== null && after !== null && Date.parse(after) > Date.parse(before), `${before} → ${after}`);
});

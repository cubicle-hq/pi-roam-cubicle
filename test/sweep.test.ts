// The sweep: a paused made Box unused for 7 days and not kept is deleted once its label and the plugin's record agree.
// The record stays, emptied, so the chat's next make takes its next key.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Cubicle } from "@cubicle-hq/sdk";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import type { BoxEventListener } from "../src/contract.server.ts";
import { CubicleBox } from "../src/contract.ts";
import { wakeGate } from "../src/server/gate.ts";
import { idleClocks } from "../src/server/leases.ts";
import { pauseIdle } from "../src/server/loop.ts";
import { commandsRunner } from "../src/server/runner.ts";
import { madeRecord, type StoredMade } from "../src/server/store.ts";
import { type FakeBox, fakeCubicle, memoryRecords } from "./fake-cubicle.ts";

const org = "acme";

const connection = { id: "connection-1", applicationId: "pi-roam", org: { name: org }, permissions: ["boxes:delete"] };

const installId = "this-pi";

const madeKey = "chat-session-1-1";

const project = "hello-world";

const chatMachine = ids.thing("chat-box-thing", CubicleBox);

const minute = 60_000;

const firstTick = Date.parse("2026-12-25T12:00:00.000Z");

const eightDaysBeforeFirstTick = "2026-12-17T12:00:00.000Z";

const sixDaysBeforeFirstTick = "2026-12-19T12:00:00.000Z";

let cubicle: Awaited<ReturnType<typeof fakeCubicle>> | undefined;

afterEach(() => cubicle?.close());

/** This Pi's made Box under `madeKey`, in `state`. */
const madeBox = ({ state }: { state: string }): FakeBox => ({
	id: crypto.randomUUID(),
	name: "chat-box",
	size: "small",
	state,
	labels: { "pi-roam-made": installId, "pi-roam-key": madeKey },
});

type LoopOver = { box: FakeBox; record: Partial<StoredMade>; listeners?: BoxEventListener[] };

/** A loop at `firstTick` over `box`, its record under `madeKey` changed by `record`; the sweep asks `listeners` first. */
async function loopOver({ box, record, listeners = [] }: LoopOver) {
	cubicle = await fakeCubicle({ connection, boxes: [box] });
	const now = () => firstTick;
	const client = new Cubicle({ apiUrl: cubicle.url, apiKey: cubicle.apiKey, org, pollIntervalMs: 10 });
	const recordOfBox = madeRecord({ boxId: box.id, org, project, thing: chatMachine });
	const { saved, records } = memoryRecords({ [madeKey]: { ...recordOfBox, ...record } });
	const clocks = idleClocks({ agentMs: 5 * minute, personMs: 20 * minute }, now);
	const gate = wakeGate(now);
	const loop = { client, runner: commandsRunner(client), installId, clocks, gate, records, saw: async () => {} };
	const tick = ({ sweep }: { sweep: boolean }) => pauseIdle({ ...loop, listeners, refusals: new Map(), sweep, now });
	const boxesAtCubicle = () => cubicle?.boxes.map((each) => each.id);

	return { saved, tick, boxesAtCubicle };
}

test("given a paused Box last used 8 days ago, a tick without the sweep keeps it, and the sweep deletes it and empties its record", async () => {
	const chatBox = madeBox({ state: "paused" });

	const { saved, tick, boxesAtCubicle } = await loopOver({
		box: chatBox,
		record: { lastUsedAt: eightDaysBeforeFirstTick },
	});

	await tick({ sweep: false });
	const boxesBeforeSweep = boxesAtCubicle();
	await tick({ sweep: true });

	assert.deepEqual(
		{ boxesBeforeSweep, boxesAfterSweep: boxesAtCubicle(), record: saved.get(madeKey) },
		{
			boxesBeforeSweep: [chatBox.id],
			boxesAfterSweep: [],
			record: {
				boxId: "",
				org: "",
				project,
				thing: "",
				lastUsedAt: eightDaysBeforeFirstTick,
				chatDeletedAt: "",
				keep: false,
			},
		},
	);
});

const boxesTheSweepKeeps = [
	{ which: "last used 6 days ago", record: { lastUsedAt: sixDaysBeforeFirstTick } },
	{ which: "kept, last used 8 days ago", record: { lastUsedAt: eightDaysBeforeFirstTick, keep: true } },
	{ which: "whose record names another Box", record: { lastUsedAt: eightDaysBeforeFirstTick, boxId: "another-box" } },
];

for (const { which, record } of boxesTheSweepKeeps) {
	test(`given a paused Box ${which}, the sweep keeps it`, async () => {
		const chatBox = madeBox({ state: "paused" });
		const { tick, boxesAtCubicle } = await loopOver({ box: chatBox, record });

		await tick({ sweep: true });

		assert.deepEqual(boxesAtCubicle(), [chatBox.id]);
	});
}

test("given a paused Box last used 8 days ago whose delete another plugin's listener refuses, the sweep keeps it", async () => {
	const chatBox = madeBox({ state: "paused" });
	const askedAbout: string[] = [];

	const refusesDeletes: BoxEventListener = {
		beforeDelete: async (box) => {
			askedAbout.push(box.boxId);
			throw new Error("the stand-in still needs this Box");
		},
	};

	const record = { lastUsedAt: eightDaysBeforeFirstTick };
	const { tick, boxesAtCubicle } = await loopOver({ box: chatBox, record, listeners: [refusesDeletes] });

	await tick({ sweep: true });

	assert.deepEqual({ askedAbout, boxes: boxesAtCubicle() }, { askedAbout: [chatBox.id], boxes: [chatBox.id] });
});

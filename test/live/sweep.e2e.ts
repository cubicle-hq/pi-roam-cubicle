// Live sweep: a tick that sweeps deletes a paused made Box whose record says it was last used 8 days ago, and keeps a
// paused Box that carries this Pi's labels but has no record, since only the record proves the plugin made it (R2.33).

import assert from "node:assert/strict";
import { test } from "node:test";
import { lit, obj } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { CubicleBox } from "../../src/contract.ts";
import { wakeGate } from "../../src/server/gate.ts";
import { idleClocks } from "../../src/server/leases.ts";
import { pauseIdle } from "../../src/server/loop.ts";
import { madeRecord } from "../../src/server/store.ts";
import { fits } from "../../src/shared/fits.ts";
import { memoryRecords } from "../fake-cubicle.ts";
import { cubicle, liveLabels, liveRun, runner } from "./live.ts";

/** The SDK's 404. */
const NotFound = obj({ name: lit("CubicleApiError"), status: lit(404) }, { open: true });

const minute = 60_000;

const recordedKey = `${liveRun}-recorded`;

const unrecordedKey = `${liveRun}-unrecorded`;

const chatMachine = ids.thing("chat-box-thing", CubicleBox);

/** Cubicle's state for Box `id`, or "gone" once it answers 404. */
const stateOf = (id: string) =>
	cubicle.boxes.get(id).then(
		(box) => box.state,
		(error) => {
			if (fits(NotFound, error)) {
				return "gone";
			}

			throw error;
		},
	);

// live.ts deletes this run's Boxes when the file ends.
test("given a paused made Box last used 8 days ago and a paused one with the labels but no record, the sweep deletes only the first", async () => {
	// This run's ID stands in for the Pi's install ID, so the loop sees no other Box.
	const madeUnder = (key: string) => {
		const labels = { ...liveLabels, "pi-roam-made": liveRun, "pi-roam-key": key };

		return cubicle.boxes.create({ size: "small", baseImage: "debian-cloud", labels });
	};

	const [recorded, unrecorded] = await Promise.all([madeUnder(recordedKey), madeUnder(unrecordedKey)]);
	await Promise.all([recorded.id, unrecorded.id].map((id) => cubicle.boxes.pause(id)));
	const eightDaysMs = 8 * 24 * 60 * minute;
	const eightDaysAgo = new Date(Date.now() - eightDaysMs).toISOString();
	const record = madeRecord({ boxId: recorded.id, org: "", project: "live-project", thing: chatMachine });
	const { records } = memoryRecords({ [recordedKey]: { ...record, lastUsedAt: eightDaysAgo } });
	const reported: unknown[] = [];

	await pauseIdle({
		client: cubicle,
		runner,
		installId: liveRun,
		clocks: idleClocks({ agentMs: 5 * minute, personMs: 20 * minute }),
		gate: wakeGate(),
		records,
		saw: async () => {},
		refusals: new Map(),
		sweep: true,
		report: (_what, error) => void reported.push(error),
	});

	assert.deepEqual(
		{ recorded: await stateOf(recorded.id), unrecorded: await stateOf(unrecorded.id), reported },
		{ recorded: "gone", unrecorded: "paused", reported: [] },
	);
});

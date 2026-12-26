// Shared setup for the live suite: one Cubicle client from an org API key, and cleanup of what this run made.

import { after } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type BoxInfo, Cubicle, type Snapshot } from "@cubicle-hq/sdk";
import { lit, obj } from "@earendil-works/pi-roam/v1";
import { apiEndpoint } from "../../src/server/client.ts";
import { commandsRunner } from "../../src/server/runner.ts";
import { fits } from "../../src/shared/fits.ts";

/** The SDK's refusal while Cubicle still uploads a snapshot of the Box. */
const Busy = obj({ name: lit("CubicleApiError"), reason: lit("box_busy") }, { open: true });

const apiKey = process.env.CUBICLE_LIVE_API_KEY;

if (!apiKey) {
	throw new Error("Set CUBICLE_LIVE_API_KEY to an org API key to run the live suite.");
}

export const liveKey = { apiUrl: apiEndpoint(), apiKey };

export const cubicle = new Cubicle(liveKey);

/** Runs the plugin's jobs through the commands API, as the plugin does with an org API key. */
export const runner = commandsRunner(cubicle);

/** Every Box the live suite makes carries this label key. */
export const liveLabelKey = "pi-roam-live";

/** The label value for this run, so one run's cleanup never deletes another run's Boxes. */
export const liveRun = `run-${Date.now().toString(36)}-${process.pid}`;

export const liveLabels = { [liveLabelKey]: liveRun };

/** Boxes this run made that Cubicle still lists and isn't already deleting. */
export async function liveBoxes() {
	const left: BoxInfo[] = [];

	for await (const box of cubicle.boxes.list({ labels: liveLabels })) {
		if (box.state !== "deleting") {
			left.push(box);
		}
	}

	return left;
}

/** Snapshots this run made: snapshots carry no labels, so the suite names each one `liveRun`. */
export async function liveSnapshots() {
	const left: Snapshot[] = [];

	for await (const snapshot of cubicle.snapshots.list()) {
		if (snapshot.name === liveRun) {
			left.push(snapshot);
		}
	}

	return left;
}

/** Deletes `box`, again every 4 s for 2 minutes while Cubicle still uploads a fresh snapshot of it (R1.18). */
async function deleteBox(box: BoxInfo, triesLeft = 30): Promise<void> {
	try {
		await cubicle.boxes.delete(box.id);
	} catch (error) {
		if (triesLeft === 0 || !fits(Busy, error)) {
			throw error;
		}

		await sleep(4000);
		await deleteBox(box, triesLeft - 1);
	}
}

after(async () => {
	const left = await liveBoxes();

	await Promise.all(left.map((box) => deleteBox(box)));
	await Promise.all((await liveSnapshots()).map((snapshot) => cubicle.snapshots.delete(snapshot.id)));
});

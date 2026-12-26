// The wake gate (TDD D8), the only code that starts a Box: a paused Box starts only within 2 minutes of a person's or
// agent's wake intent, so background reconnects and an open Box page leave it paused (R1.11, R2.7). Each Box also has a
// lock: a pause and a connect to the same Box never overlap, so a connect can't read the Box running and then reach it
// paused, which would wake it.

import type { BoxInfo } from "@cubicle-hq/sdk";
import { invalid } from "@earendil-works/pi-roam/v1";
import { messages } from "../messages.ts";
import type { CubicleClient } from "./client.ts";

/** How long after a wake intent admit may start the Box. */
const intentMs = 2 * 60_000;

/** A gate holding its own intents, keyed by Cubicle Box ID; `now` reads the clock. */
export function wakeGate(now = Date.now) {
	const intents = new Map<string, number>();
	/** Each made Box's state at the loop's last tick. */
	const seen = new Map<string, string>();
	/** Each locked Box's last holder, settled once it's done. */
	const locks = new Map<string, Promise<unknown>>();

	const asked = (boxId: string) => {
		const at = intents.get(boxId);

		return at !== undefined && now() - at <= intentMs;
	};

	const asleep = (state: string) => state === "paused" || state === "pausing";

	const refusal = (boxId: string, state: string) =>
		invalid("args", `cubicle: box ${boxId} is ${state} and nobody asked to wake it`, {
			message: messages.message("boxAsleep"),
		});

	return {
		/** A person or an agent asked for Box `boxId`. */
		intent(boxId: string) {
			intents.set(boxId, now());
		},
		/** The Box was paused on purpose, so no earlier intent may undo it. */
		paused(boxId: string) {
			intents.delete(boxId);
		},
		/** The pause loop saw Box `boxId` in `state`. */
		saw(boxId: string, state: string) {
			seen.set(boxId, state);
		},
		/** Runs `use` once every earlier holder of Box `boxId`'s lock is done, holding the lock until `use` settles. */
		withBox<T>(boxId: string, use: () => Promise<T>): Promise<T> {
			const result = (locks.get(boxId) ?? Promise.resolve()).then(use);
			const done = result.catch(() => undefined);
			locks.set(boxId, done);
			void done.then(() => {
				if (locks.get(boxId) === done) {
					locks.delete(boxId);
				}
			});

			return result;
		},
		/** Whether anything holds or waits for Box `boxId`'s lock. */
		held: (boxId: string) => locks.has(boxId),
		/** Returns Box `boxId`, starting it if paused and asked for in the last 2 minutes; otherwise throws, leaving it. */
		async admit(client: CubicleClient, boxId: string, signal?: AbortSignal): Promise<BoxInfo> {
			const known = seen.get(boxId);

			// A refusal answers from the loop's last tick, so a paused Box's open page costs no read every 5 s.
			if (!asked(boxId) && known !== undefined && asleep(known)) {
				throw refusal(boxId, known);
			}

			const box = await client.boxes.get(boxId, { signal });

			if (asleep(box.state) && !asked(boxId)) {
				throw refusal(boxId, box.state);
			}

			// Only the loop marks a Box asleep, so a wake from outside can't leave a stale refusal behind.
			seen.delete(boxId);

			return asleep(box.state) ? client.boxes.start(boxId, { signal }) : box;
		},
		/**
		 * After an unasked connect at `connectedAt` to `box` as admit read it: if Cubicle's own idle pause was due by then,
		 * it may have paused the Box and the gateway woken it, so pauses it again, keeping memory, and throws.
		 */
		async recheck(client: CubicleClient, box: BoxInfo, connectedAt: number) {
			if (asked(box.id) || !box.pauseAt || Date.parse(box.pauseAt) > connectedAt) {
				return;
			}

			const again = await client.boxes.get(box.id);

			if (again.state === "running") {
				await client.boxes.pause(box.id, { includeMemory: true });
			}

			throw refusal(box.id, "paused");
		},
	};
}

export type WakeGate = ReturnType<typeof wakeGate>;

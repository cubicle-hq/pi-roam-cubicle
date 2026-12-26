// The pause loop (TDD D9): every 30 seconds it reads the Boxes this Pi made and pauses, with memory, each one past both
// of its clocks' windows. Cubicle's own idle timer never fires under Pi Roam's traffic (R1.10), so this is the rule.
// A Box kept awake gets a no-op command once Cubicle's last activity is 10 minutes old, so its backstop waits (R2.2).
// The record keeps when each Box was last awake, and a sweep deletes a paused Box unused for 7 days (PRD D7).
// A running Box gets a fresh git token once the loop sees it come back, and again every 45 minutes (TDD D12).
// The loop never pauses a Box while a job holds its lock in the wake gate (TDD D9).

import type { BoxInfo } from "@cubicle-hq/sdk";
import {
	BACKGROUND_CONTEXT,
	contribute,
	type FacetHost,
	lit,
	obj,
	type PiRoamPrincipal,
	reportError,
} from "@earendil-works/pi-roam/v1";
import type { BoxEventListener } from "../contract.server.ts";
import { CubicleBoxId } from "../contract.ts";
import { boxesPlugin } from "../plugin.ts";
import { fits } from "../shared/fits.ts";
import { CubicleAccess } from "./access.ts";
import { deleteMade, type MadeRecords } from "./boxes.ts";
import type { CubicleClient } from "./client.ts";
import type { WakeGate } from "./gate.ts";
import type { IdleClocks } from "./leases.ts";
import { run } from "./on-box.ts";
import type { BoxRunner } from "./runner.ts";
import type { StoredMade } from "./store.ts";

const tickMs = 30_000;

const touchAfterMs = 10 * 60_000;

/** How far a Box's last use moves before the record is written again. */
const usedStepMs = 10 * 60_000;

const unusedMs = 7 * 24 * 60 * 60_000;

/** How often the loop sweeps, from the server's start. */
export const sweepEveryMs = 60 * 60_000;

/** Refused pauses in a row before one is reported (R2.8). */
const refusalsReported = 3;

/** How long a handed git token serves before the loop hands another; GitHub's last an hour. */
const handEveryMs = 45 * 60_000;

/** When the sweep deletes `record`'s Box: 7 days after its last use; "" when kept, or before the loop first saw it. */
export const deleteAfter = ({ keep, lastUsedAt }: StoredMade) =>
	keep || lastUsedAt === "" ? "" : new Date(Date.parse(lastUsedAt) + unusedMs).toISOString();

export type PauseTick = {
	client: CubicleClient;
	/** Runs the touch. */
	runner: BoxRunner;
	/** This Pi's `pi-roam-made` label value. */
	installId: string;
	clocks: IdleClocks;
	gate: WakeGate;
	/** The made records, by make key. */
	records: MadeRecords;
	/** Whether this tick also deletes paused Boxes unused for 7 days and not kept. */
	sweep?: boolean;
	/** Other plugins' listeners, asked before the sweep deletes a Box. */
	listeners?: readonly BoxEventListener[];
	/** Keeps what the loop saw of `machine`'s Box, `paused` once the loop paused it. */
	saw: (machine: CubicleBoxId, box: BoxInfo, paused: boolean) => Promise<void>;
	/** Runs under the Box's lock just before the loop pauses `machine`'s Box. */
	pausing?(machine: CubicleBoxId): Promise<void>;
	/** How many ticks in a row each Box, by Cubicle Box ID, refused its pause as starting. */
	refusals: Map<string, number>;
	/** Hands a running Box its git token: when the loop sees it come back, and every 45 minutes. */
	rehand?: TokenHands;
	now?: () => number;
	report?: typeof reportError;
	signal?: AbortSignal | undefined;
};

export type TokenHands = {
	/** When the loop last handed each running Box, by Cubicle Box ID; a Box seen not running leaves it. */
	handed: Map<string, number>;
	hand: (record: StoredMade, boxId: string) => Promise<void>;
};

/** The SDK's "box is starting" refusal of a pause. */
const Superseded = obj({ name: lit("CubicleBoxError"), code: lit("box_superseded") }, { open: true });

/**
 * One tick: pauses every running made Box past both windows, and touches each one kept awake. A Box that fails to pause
 * is tried next tick; one that refuses as starting is reported only after 3 ticks in a row. A failed sweep is tried at
 * the next.
 */
export async function pauseIdle(tick: PauseTick) {
	const { client, runner, installId, clocks, gate, records, saw, refusals, signal } = tick;
	const { now = Date.now, report = reportError } = tick;

	// One list call; status reads aren't activity, so the loop itself keeps no Box awake.
	for await (const box of client.boxes.list({ labels: { "pi-roam-made": installId }, signal })) {
		// A project's builder carries no make key, and a failed, retired or swept make names no thing.
		const key = box.labels["pi-roam-key"];
		const record = key ? await records.get(key) : undefined;

		if (!key || !record?.thing || !fits(CubicleBoxId, record.thing)) {
			continue;
		}

		const machine = record.thing;
		// Cubicle clears a paused Box's last activity (R2.34), so the record keeps the last use: a Box not paused is in
		// use, and a record from before this version starts its 7 days at its first tick.
		const lastUsed = Date.parse(record.lastUsedAt);
		const inUse = box.state !== "paused" || Number.isNaN(lastUsed);

		if (inUse && !(now() - lastUsed < usedStepMs)) {
			await records.set(key, { ...record, lastUsedAt: new Date(now()).toISOString() });
		}

		// `lastUsed` predates this tick's write, so only a paused Box may be swept.
		if (tick.sweep && box.state === "paused" && !record.keep && now() - lastUsed >= unusedMs) {
			await deleteMade({ client, records, installId, listeners: tick.listeners }, box, signal)
				.then(async (deleted) => {
					if (deleted) {
						await saw(machine, { ...box, state: "deleting" }, false);
					}
				})
				.catch((error) => report(`cubicle: sweeping box ${box.id}`, error));
			continue;
		}

		gate.saw(box.id, box.state);
		const idle = clocks.idle(box.id, box.state);

		if (box.state !== "running" || !idle) {
			refusals.delete(box.id);

			if (tick.rehand) {
				await rehand(tick.rehand, record, box, now(), report);
			}

			const lastActivity = Date.parse(box.lastActivityAt ?? "");

			if (box.state === "running" && now() - lastActivity >= touchAfterMs) {
				await run(runner, box.id, ["true"], 30).catch((error) => report(`cubicle: touching box ${box.id}`, error));
			}

			await saw(machine, box, false);
			continue;
		}

		// A job holding the lock may be connecting, and the gateway would wake the Box it reaches; try at the next tick.
		if (gate.held(box.id)) {
			continue;
		}

		gate.paused(box.id);

		try {
			const pause = async () => {
				await tick.pausing?.(machine);

				return client.boxes.pause(box.id, { includeMemory: true, signal });
			};

			const paused = await gate.withBox(box.id, pause);
			gate.saw(box.id, paused.state);
			await saw(machine, paused, true);
		} catch (error) {
			// The SDK's "box is starting": something else, most likely a reconnect, started the Box (research §6).
			const starting = fits(Superseded, error);
			const inARow = (refusals.get(box.id) ?? 0) + 1;
			refusals.set(box.id, starting ? inARow : 0);

			if (!starting || inARow >= refusalsReported) {
				report(`cubicle: pausing idle box ${box.id}`, error);
			}
		}
	}
}

/**
 * Hands a running `box` its token unless this loop did in the last 45 minutes; a Box not running loses its turn, so it
 * gets one as soon as it's seen back. A failed hand is reported and tried again at the next tick.
 */
async function rehand(
	{ handed, hand }: TokenHands,
	record: StoredMade,
	box: BoxInfo,
	at: number,
	report: typeof reportError,
) {
	if (box.state !== "running") {
		return void handed.delete(box.id);
	}

	const handedAt = handed.get(box.id);

	if (handedAt !== undefined && at - handedAt < handEveryMs) {
		return;
	}

	try {
		await hand(record, box.id);
		handed.set(box.id, at);
	} catch (error) {
		report(`cubicle: handing box ${box.id} its git token`, error);
	}
}

/** Ticks `CubicleAccess.pauseIdle` every 30 s while the server runs. */
export function serveLoop(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, boxesPlugin.id("pause-loop"), (self) => {
		const access = self.get(CubicleAccess, {});
		// A tick still pausing a Box when the next is due lets that one pass.
		let ticking = false;

		const tick = async () => {
			if (ticking) {
				return;
			}

			ticking = true;
			await access
				.pauseIdle({}, BACKGROUND_CONTEXT)
				.catch((error) => reportError("cubicle: pause loop", error))
				.finally(() => {
					ticking = false;
				});
		};

		self.open(
			async () => setInterval(() => void tick(), tickMs),
			(timer) => clearInterval(timer),
		);
	});
}

// Live resume and token: a Box with the resume unit and a loop handing its token is stopped (memory dropped) and
// started. The unit has run .agents/resume at boot, and the loop's tick that sees the Box back hands the token again
// (R1.13). The token is a dummy through the plugin's hand-off, since the live GitHub App doesn't exist yet.

import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { CubicleBox } from "../../src/contract.ts";
import { wakeGate } from "../../src/server/gate.ts";
import { idleClocks } from "../../src/server/leases.ts";
import { pauseIdle, type TokenHands } from "../../src/server/loop.ts";
import { gitTokenPath, handToken, installResume, run } from "../../src/server/on-box.ts";
import { madeRecord } from "../../src/server/store.ts";
import { memoryRecords } from "../fake-cubicle.ts";
import { cubicle, liveLabels, liveRun, runner } from "./live.ts";

const minute = 60_000;

const madeKey = `${liveRun}-chat`;

const chatMachine = ids.thing("chat-box-thing", CubicleBox);

const dummyToken = "dummy-token-for-the-live-suite";

const resumeMarker = "/home/cubicle/resume-ran";

const commandLimitSeconds = 30;

// The unit runs once the boot reaches multi-user, a few seconds after Cubicle says running; this waits up to a minute.
const markerPolls = 12;

const markerPollMs = 5000;

// Left without the executable bit, as a repo may commit it; the unit sets the bit.
const writeResume = `mkdir -p /home/cubicle/repo/.agents
printf '#!/bin/sh\\ndate > ${resumeMarker}\\n' > /home/cubicle/repo/.agents/resume`;

// live.ts deletes this run's Boxes when the file ends.
test("given a Box with the resume unit, a Stop and a Start run .agents/resume, and the loop hands the token back", async () => {
	const labels = { ...liveLabels, "pi-roam-made": liveRun, "pi-roam-key": madeKey };
	const box = await cubicle.boxes.create({ size: "small", baseImage: "debian-cloud", labels });
	const onBox = (argv: string[]) => run(runner, box.id, argv, commandLimitSeconds);
	const exists = async (path: string) => (await onBox(["test", "-e", path])).exitCode === 0;

	assert.equal((await onBox(["sh", "-ec", writeResume])).exitCode, 0);
	await installResume(runner, box.id);

	const hand: TokenHands["hand"] = (_record, boxId) => handToken(runner, boxId, dummyToken);
	const record = madeRecord({ boxId: box.id, org: "", project: "", thing: chatMachine });

	const loop = {
		client: cubicle,
		runner,
		installId: liveRun,
		clocks: idleClocks({ agentMs: 5 * minute, personMs: 20 * minute }),
		gate: wakeGate(),
		records: memoryRecords({ [madeKey]: record }).records,
		saw: async () => {},
		refusals: new Map(),
		rehand: { handed: new Map(), hand },
	};

	await pauseIdle(loop);
	const before = { marker: await exists(resumeMarker), token: await exists(gitTokenPath) };
	await cubicle.boxes.pause(box.id, { includeMemory: false });
	await pauseIdle(loop);
	await cubicle.boxes.start(box.id);
	const tokenAfterStart = await exists(gitTokenPath);
	await pauseIdle(loop);

	let marker = await exists(resumeMarker);

	for (let poll = 0; !marker && poll < markerPolls; poll++) {
		await sleep(markerPollMs);
		marker = await exists(resumeMarker);
	}

	const token = (await onBox(["cat", gitTokenPath])).log;
	assert.deepEqual(
		{ before, tokenAfterStart, after: { marker, token } },
		{ before: { marker: false, token: true }, tokenAfterStart: false, after: { marker: true, token: dummyToken } },
	);
});

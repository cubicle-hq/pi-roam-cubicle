// Live forks: a fork of a running Box the stand-in made keeps no chat label, takes its own key label and has no stand-in
// cleanup path, and the stand-in's service, which the fork resumed from its source's memory, reports the fork's host name
// once restarted.

import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { testServer } from "@earendil-works/pi-roam/v1/testing";
import { CubicleBoxHooks } from "../../src/contract.server.ts";
import { installServices } from "../../src/server/on-box.ts";
import { CubicleStore, madeRecord } from "../../src/server/store.ts";
import { attachAtPi, stagePlugin, stageStandIn, standInCleanupPath, standInService } from "../hooked-pi.ts";
import { cubicle, liveKey, liveLabels, liveRun, runner } from "./live.ts";

// The service reports the host it started on, as a plugin's agent that names its machine would.
const reportFile = "/home/cubicle/standin-host";

const command = `hostname > ${reportFile}; exec sleep 600`;

const service = { ...standInService, command, cwd: "", port: undefined, env: {} };

// A restarted service reports within seconds; this polls up to a minute.
const polls = 12;

const pollMs = 5000;

/** What `script` prints as root on Box `boxId`. */
const onBox = async (boxId: string, script: string) =>
	(await runner.run(boxId, { argv: ["sh", "-c", script], timeoutSeconds: 60, root: true })).stdout.trim();

/** Box `boxId`'s host name, and the one its service reported once it's that, or after the last poll. */
async function reportedHost(boxId: string) {
	const host = await onBox(boxId, "hostname");
	let seen = "";

	for (let poll = 0; poll < polls && seen !== host; poll++) {
		seen = await sleep(poll === 0 ? 0 : pollMs).then(() => onBox(boxId, `cat ${reportFile} 2>/dev/null || true`));
	}

	return { host, seen };
}

// live.ts deletes this run's Boxes when the file ends; the fork inherits the run's label.
test("given a running Box the stand-in made with a chat label, its fork has no chat label or cleanup path, its own key, and its service reports the fork's host", async (t) => {
	const labels = { ...liveLabels, "pi-roam": "true", "pi-roam-chat": `session-${liveRun}` };
	const box = await cubicle.boxes.create({ size: "small", baseImage: "debian-cloud", labels });
	await installServices(runner, box.id, [service]);
	const makeCleanupPath = `mkdir -p "$(dirname ${standInCleanupPath})" && touch ${standInCleanupPath}`;
	await onBox(box.id, `mkdir -p /home/cubicle/repo && ${makeCleanupPath} && systemctl start cubicle-pi.target`);
	const source = await reportedHost(box.id);
	const plugin = await stagePlugin();
	const standIn = await stageStandIn(plugin);
	const server = await testServer({ plugins: [plugin, standIn] }, ctx);

	try {
		const machine = await attachAtPi(server, { apiKey: liveKey.apiKey, boxRef: box.id });
		const made = { ...madeRecord({ boxId: box.id, org: "", project: "", thing: machine }), owner: "test.standin" };

		const { boxId } = await server.host.root(async (c) => {
			await (await c.get(CubicleStore, {})).setMade({ key: `${liveRun}-source`, made }, c);

			return (await c.get(CubicleBoxHooks, { caller: "test.standin" })).forkBox({ box: machine, key: liveRun }, c);
		}, ctx);

		const fork = await cubicle.boxes.get(boxId);
		const forkHost = await reportedHost(boxId);
		const cleanupPath = await onBox(boxId, `test -e ${standInCleanupPath} && echo kept || echo gone`);
		t.diagnostic(
			JSON.stringify({ sourceBox: box.id, fork: fork.id, labels: fork.labels, source, forkHost, cleanupPath }),
		);

		assert.deepEqual(
			{ chatLabel: fork.labels["pi-roam-chat"], keyLabel: fork.labels["pi-roam-key"] },
			{ chatLabel: undefined, keyLabel: `fork-test.standin-${liveRun}` },
		);
		assert.deepEqual(
			{ cleanupPath, reported: forkHost.seen, newHost: forkHost.host !== source.host },
			{ cleanupPath: "gone", reported: forkHost.host, newHost: true },
		);
	} finally {
		await server.close(ctx);
		await Promise.all([plugin, standIn].map((dir) => rm(dir, { recursive: true, force: true })));
	}
});

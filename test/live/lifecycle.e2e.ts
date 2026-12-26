// Live Restart: a Box running a service boots again within 40 s, and systemd brings the service back.

import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { restart } from "../../src/server/api.ts";
import { installServices, run, tryIt } from "../../src/server/on-box.ts";
import { parseServices } from "../../src/server/services.ts";
import { cubicle, liveKey, liveLabels, runner } from "./live.ts";

// A boot reaches the target a few seconds after Cubicle says running; this polls up to a minute.
const polls = 12;

const pollMs = 5000;

// live.ts deletes this run's Boxes when the file ends.
test("given a Box running a service, restart has it running within 40 s and the service back", async (t) => {
	const restartLimitMs = 40_000;
	const box = await cubicle.boxes.create({ size: "small", baseImage: "debian-cloud", labels: liveLabels });
	const isActive = async () => (await tryIt(runner, box.id, "systemctl is-active cubicle-svc-web.service")).log;
	await run(runner, box.id, ["mkdir", "-p", "/home/cubicle/repo"], 30);
	await installServices(runner, box.id, parseServices("services:\n  web:\n    command: exec sleep 600\n").services);
	await run(runner, box.id, ["sudo", "systemctl", "start", "cubicle-pi.target"], 30);
	const restartedAt = Date.now();

	const restarted = await restart(cubicle, liveKey, box.id);
	const restartMs = Date.now() - restartedAt;
	let web = await isActive();

	for (let poll = 0; poll < polls && web !== "active\n"; poll++) {
		web = await sleep(pollMs).then(isActive);
	}

	t.diagnostic(`restart took ${restartMs} ms; web is ${web.trim()}`);

	assert.ok(restartMs < restartLimitMs, `restart took ${restartMs} ms`);
	assert.deepEqual({ state: restarted.state, web }, { state: "running", web: "active\n" });
});

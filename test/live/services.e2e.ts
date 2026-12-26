// Live services: a service whose command holds `%T` and `;` is installed enabled, not started, as the build does. A
// Stop and Start (a boot) starts it with the command as written, and a kill brings it back. A service's port gets a
// private preview that answers, and a service that keeps exiting reads as unhealthy.

import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { installServices, run } from "../../src/server/on-box.ts";
import { openServicePreviews, parseServices, serviceHealth } from "../../src/server/services.ts";
import { cubicle, liveLabels, runner } from "./live.ts";

const startsFile = "/home/cubicle/starts";

// Each start appends a line; inline in a unit, systemd would turn %T into /tmp and run only the first statement.
const servicesFile = `services:\n  web:\n    command: echo "%T started" >> ${startsFile}; exec sleep 600\n`;

// A boot reaches the target a few seconds after Cubicle says running; this polls up to a minute.
const polls = 12;

const pollMs = 5000;

// live.ts deletes this run's Boxes when the file ends.
test("given a service with %T and ;, a boot starts it as written and a kill brings it back", async () => {
	const box = await cubicle.boxes.create({ size: "small", baseImage: "debian-cloud", labels: liveLabels });
	const onBox = async (argv: string[]) => (await run(runner, box.id, argv, 30)).log;
	const isActive = async () => (await onBox(["systemctl", "is-active", "cubicle-svc-web.service"])).trim();
	const starts = () => onBox(["sh", "-c", `cat ${startsFile} 2>/dev/null`]);

	const startsOnceRunning = async ({ count }: { count: number }) => {
		for (let poll = 0; poll < polls && (await starts()).split("\n").length <= count; poll++) {
			await sleep(pollMs);
		}

		return (await isActive()) === "active" ? starts() : "not running";
	};

	await onBox(["mkdir", "-p", "/home/cubicle/repo"]);
	await installServices(runner, box.id, parseServices(servicesFile).services);
	const beforeBoot = await isActive();
	await cubicle.boxes.pause(box.id, { includeMemory: false });
	await cubicle.boxes.start(box.id);
	const afterBoot = await startsOnceRunning({ count: 1 });
	await onBox(["sudo", "systemctl", "kill", "--signal=KILL", "cubicle-svc-web.service"]);
	const afterKill = await startsOnceRunning({ count: 2 });

	assert.deepEqual(
		{ beforeBoot, afterBoot, afterKill },
		{ beforeBoot: "inactive", afterBoot: "%T started\n", afterKill: "%T started\n%T started\n" },
	);
});

const webPort = 8080;

const previewAndCrashFile = `services:
  web:
    command: exec python3 -m http.server "$PORT"
    port: ${webPort}
  crash:
    command: exit 1
`;

test("given web on a port and crash exiting 1, web's preview answers 200 and crash reads as unhealthy", async (t) => {
	const box = await cubicle.boxes.create({ size: "small", baseImage: "debian-cloud", labels: liveLabels });
	await run(runner, box.id, ["mkdir", "-p", "/home/cubicle/repo/.amp"], 30);
	await cubicle.boxes.files(box.id).write("/home/cubicle/repo/.amp/services.yaml", previewAndCrashFile);
	await installServices(runner, box.id, parseServices(previewAndCrashFile).services);
	await run(runner, box.id, ["sudo", "systemctl", "start", "cubicle-pi.target"], 30);

	const [preview] = await openServicePreviews(runner, cubicle, box.id);
	assert.ok(preview, "web's port has no preview");

	// The preview answers 200 only once the server listens.
	const fetchPreview = async () => {
		const options = { headers: { "X-Cubicle-Preview-Token": preview.token }, signal: AbortSignal.timeout(pollMs) };

		return (await fetch(preview.url, options)).status;
	};

	let status = await fetchPreview();

	for (let poll = 0; poll < polls && status !== 200; poll++) {
		status = await sleep(pollMs).then(fetchPreview);
	}

	const crashHealth = async () => (await serviceHealth(runner, box.id)).find(({ name }) => name === "crash");
	let crash = await crashHealth();

	for (let poll = 0; poll < polls && crash?.healthy !== false; poll++) {
		crash = await sleep(pollMs).then(crashHealth);
	}

	t.diagnostic(`preview ${preview.port} answered ${status}; crash: ${JSON.stringify(crash)}`);

	assert.deepEqual(
		{
			previewPort: preview.port,
			status,
			crashHealthy: crash?.healthy,
			atLeastFiveRestarts: Number(crash?.restarts) >= 5,
		},
		{ previewPort: webPort, status: 200, crashHealthy: false, atLeastFiveRestarts: true },
	);
});

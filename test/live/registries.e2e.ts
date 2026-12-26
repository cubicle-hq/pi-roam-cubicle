// Live secrets for other plugins' services: a service reads its secret from tmpfs, no file outside /run holds it, and
// by the time a memory snapshot is taken the secret is gone and the service stopped. Writing it again starts it.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { clearSecrets, installServices, writeSecrets } from "../../src/server/on-box.ts";
import { cubicle, liveLabels, liveRun, runner } from "./live.ts";

const seenFile = "/home/cubicle/standin-seen";

// The service writes its secret's hash, which shows it read the secret without putting the secret on disk.
const command = `printf %s "$STANDIN_TOKEN" | sha256sum > ${seenFile}; exec sleep 600`;

const service = { name: "standin-agent", command, cwd: "", port: undefined, env: {} };

const secret = { STANDIN_TOKEN: `standin-secret-${liveRun}` };

const secretHash = `${createHash("sha256").update(secret.STANDIN_TOKEN).digest("hex")}  -`;

// The service starts within seconds of its secret; this polls up to a minute.
const polls = 12;

const pollMs = 5000;

// live.ts deletes this run's Boxes and snapshots when the file ends.
test("given a plugin service's secret, only /run holds it, and a memory snapshot finds it gone and the service stopped", async (t) => {
	const box = await cubicle.boxes.create({ size: "small", baseImage: "debian-cloud", labels: liveLabels });

	// Every job carries stdin, so the search below can take the secret there instead of in its argv.
	const onBox = async (script: string, stdin = "") =>
		(await runner.run(box.id, { argv: ["sh", "-c", script], timeoutSeconds: 60, root: true, stdin })).stdout.trim();

	const isActive = () => onBox("systemctl is-active cubicle-svc-standin-agent.service || true");
	await onBox("mkdir -p /home/cubicle/repo");
	await installServices(runner, box.id, [service]);
	await writeSecrets(runner, box.id, { service: service.name, values: secret });
	let seen = await onBox(`cat ${seenFile} 2>/dev/null || true`);

	for (let poll = 0; poll < polls && seen !== secretHash; poll++) {
		seen = await sleep(pollMs).then(() => onBox(`cat ${seenFile} 2>/dev/null || true`));
	}

	const filesHoldingIt = await onBox("grep -rlF -f - /etc /home /var/log /tmp /run || true", secret.STANDIN_TOKEN);
	await clearSecrets(runner, box.id);
	const beforeSnapshot = { file: await onBox("ls /run/cubicle-pi/secrets"), service: await isActive() };
	await cubicle.boxes.snapshot(box.id, liveRun, { includeMemory: true });
	await writeSecrets(runner, box.id, { service: service.name, values: secret });
	const afterSnapshot = await isActive();
	t.diagnostic(JSON.stringify({ seen, filesHoldingIt, beforeSnapshot, afterSnapshot }));

	assert.deepEqual(
		{ seen, filesHoldingIt, beforeSnapshot, afterSnapshot },
		{
			seen: secretHash,
			filesHoldingIt: "/run/cubicle-pi/secrets/standin-agent.env",
			beforeSnapshot: { file: "", service: "inactive" },
			afterSnapshot: "active",
		},
	);
});

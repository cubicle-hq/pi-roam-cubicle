// The shared job cases against both transports: the commands API on a fake Cubicle that runs each command on this
// machine, and SSH through the wake gate with a local `sh` standing in for the gateway.

import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Cubicle } from "@cubicle-hq/sdk";
import { wakeGate } from "../src/server/gate.ts";
import { commandsRunner, sshRunner } from "../src/server/runner.ts";
import { fakeCubicle } from "./fake-cubicle.ts";
import { localSh, runnerCases, unusedTarget } from "./runner-cases.ts";

const org = "acme";

const connection = { id: "connection-1", applicationId: "pi-roam", org: { name: org }, permissions: ["boxes:exec"] };

// A UUID, since the SDK reads any other reference as a Box name in the org.
const boxId = "44444444-4444-4444-8444-444444444444";

const runningBox = { id: boxId, name: "dev", size: "small", state: "running" };

/** A commands runner on a running Box of a fake Cubicle that runs each command, and writes, on this machine. */
async function overCommands() {
	const fake = await fakeCubicle({ connection, boxes: [runningBox], runCommands: true });
	const runner = commandsRunner(new Cubicle({ apiUrl: fake.url, apiKey: fake.apiKey, org }));
	const folder = await mkdtemp(join(tmpdir(), "cubicle-commands-box-"));
	const written = (path: string) => fake.files.get(`${boxId}:${path}`);

	const stop = async () => {
		await fake.close();
		await rm(folder, { recursive: true, force: true });
	};

	return { runner, boxId, folder, written, stop };
}

runnerCases("commands API", overCommands);

test("commands API: given a job with stdin, the file carrying it is gone once the job ends", async () => {
	const { runner, stop } = await overCommands();
	const jobLimitSeconds = 10;
	const variablesFile = "GREETING=hello\n";
	const stdinFiles = async () => (await readdir("/dev/shm")).filter((name) => name.startsWith("cubicle-pi-stdin-"));

	try {
		await runner.run(boxId, { argv: ["cat"], timeoutSeconds: jobLimitSeconds, stdin: variablesFile });

		assert.deepEqual(await stdinFiles(), []);
	} finally {
		await stop();
	}
});

/** An SSH runner on a running Box of a fake Cubicle, writing under a fresh folder of this machine. */
async function overSsh() {
	const fake = await fakeCubicle({ connection, boxes: [{ ...runningBox }] });
	const client = new Cubicle({ apiUrl: fake.url, apiKey: fake.apiKey, org });
	const runner = sshRunner({ gate: wakeGate(), client, targetOf: async () => unusedTarget, launch: localSh });
	const folder = await mkdtemp(join(tmpdir(), "cubicle-ssh-box-"));
	const written = (path: string) => readFile(path, "utf8").catch(() => undefined);

	const stop = async () => {
		await fake.close();
		await rm(folder, { recursive: true, force: true });
	};

	return { runner, boxId, folder, written, stop };
}

runnerCases("SSH", overSsh);

test("SSH: given a token written to a path, only its owner, the SSH user, may read it", async () => {
	const { runner, folder, stop } = await overSsh();
	const tokenPath = join(folder, "git-token");
	const handedToken = "ghs_handed_token";
	const ownerReadWriteOnly = 0o600;
	const permissionBits = 0o777;

	try {
		await runner.write(boxId, tokenPath, handedToken);

		assert.equal((await stat(tokenPath)).mode & permissionBits, ownerReadWriteOnly);
	} finally {
		await stop();
	}
});

// Try it against a fake Cubicle, on both transports: a person's command under a 30 s limit on the Box, in a login shell.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Cubicle } from "@cubicle-hq/sdk";
import { wakeGate } from "../src/server/gate.ts";
import { tryIt } from "../src/server/on-box.ts";
import { commandsRunner, sshRunner } from "../src/server/runner.ts";
import { fakeCubicle } from "./fake-cubicle.ts";
import { localSh, unusedTarget } from "./runner-cases.ts";

const org = "acme";

const connection = { id: "connection-1", applicationId: "pi-roam", org: { name: org }, permissions: ["boxes:write"] };

// A UUID, since the SDK reads any other reference as a Box name in the org.
const boxId = "33333333-3333-4333-8333-333333333333";

let cubicle: Awaited<ReturnType<typeof fakeCubicle>> | undefined;

afterEach(() => cubicle?.close());

/** A client of a fake Cubicle holding one running Box. */
async function runningBox(options: Omit<Parameters<typeof fakeCubicle>[0], "connection" | "boxes"> = {}) {
	const box = { id: boxId, name: "dev", size: "small", state: "running" };
	cubicle = await fakeCubicle({ connection, boxes: [box], ...options });

	const client = new Cubicle({ apiUrl: cubicle.url, apiKey: cubicle.apiKey, org });

	return { fake: cubicle, client, runner: commandsRunner(client) };
}

test("given a command that prints and fails, Try it runs it in a login shell and answers its exit code and log", async () => {
	const command = "uname -a && false";
	const unameLine = "Linux dev 6.1.0 x86_64 GNU/Linux\n";
	const failedExitCode = 1;
	const { fake, runner } = await runningBox({ stdoutOf: () => unameLine, exitCodeOf: () => failedExitCode });

	const tried = await tryIt(runner, boxId, command);

	assert.deepEqual(
		{ ran: fake.commands, tried },
		{ ran: [["timeout", "30s", "bash", "-lc", command]], tried: { exitCode: failedExitCode, log: unameLine } },
	);
});

test("given a sign-in's SSH runner, Try it runs the command in a login shell on the Box and answers its log", async () => {
	const { client } = await runningBox();
	const runner = sshRunner({ gate: wakeGate(), client, targetOf: async () => unusedTarget, launch: localSh });

	const tried = await tryIt(runner, boxId, "echo tried over ssh");

	assert.deepEqual(tried, { exitCode: 0, log: "tried over ssh\n" });
});

// Job cases every BoxRunner transport must pass (TDD D4), so the transports can't drift apart.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { BoxRunner } from "../src/server/runner.ts";
import { collect, type SshLaunch } from "../src/server/ssh.ts";

/** Runs each SSH command with this machine's `sh`, as the gateway runs it on the Box. */
export const localSh: SshLaunch = (_target, command, stdin, limitMs) => collect("sh", ["-c", command], stdin, limitMs);

/** A target no test connects to: `localSh` ignores it. */
export const unusedTarget = { host: "", user: "", identityFile: "", knownHostsFile: "", hostKeyAlias: "" };

/** A runner on a Box whose jobs run on this machine, a folder it may write in, what `write` left at a path, and a stop. */
export type RunnerUnderTest = {
	runner: BoxRunner;
	boxId: string;
	folder: string;
	written: (path: string) => string | undefined | Promise<string | undefined>;
	stop(): Promise<void>;
};

/** Registers the shared job cases for `transport`, each on a fresh runner from `start`. */
export function runnerCases(transport: string, start: () => Promise<RunnerUnderTest>) {
	const runnerTest = (name: string, body: (under: RunnerUnderTest) => Promise<void>) =>
		test(`${transport}: ${name}`, async () => {
			const under = await start();

			try {
				await body(under);
			} finally {
				await under.stop();
			}
		});

	/** A limit no case but the time-limit one comes near. */
	const limitSeconds = 10;

	runnerTest(
		"given a job that prints and exits 3, run answers exit code 3 and both outputs",
		async ({ runner, boxId }) => {
			const failedExitCode = 3;
			const argv = ["sh", "-c", `echo printed; echo complained >&2; exit ${failedExitCode}`];

			assert.deepEqual(await runner.run(boxId, { argv, timeoutSeconds: limitSeconds }), {
				exitCode: failedExitCode,
				stdout: "printed\n",
				stderr: "complained\n",
			});
		},
	);

	runnerTest("given an argument holding % and ;, the program gets it as one word", async ({ runner, boxId }) => {
		const argumentWithShellCharacters = "50%T; echo injected";
		const argv = ["printf", "%s", argumentWithShellCharacters];

		const { stdout } = await runner.run(boxId, { argv, timeoutSeconds: limitSeconds });

		assert.equal(stdout, "50%T; echo injected");
	});

	runnerTest("given a job that outlasts its time limit, run throws", async ({ runner, boxId }) => {
		const sleepPastItsLimit = { argv: ["sleep", "5"], timeoutSeconds: 1 };

		await assert.rejects(runner.run(boxId, sleepPastItsLimit));
	});

	runnerTest("given a job that exits 124 itself well inside its limit, run answers 124", async ({ runner, boxId }) => {
		const exitCodeOfTimeout = 124;
		const argv = ["sh", "-c", `exit ${exitCodeOfTimeout}`];

		const { exitCode } = await runner.run(boxId, { argv, timeoutSeconds: limitSeconds });

		assert.equal(exitCode, 124);
	});

	runnerTest("given a variables file on stdin, the job reads it whole", async ({ runner, boxId }) => {
		const variablesFile = "GREETING='it'\\''s here'\n";

		const { stdout } = await runner.run(boxId, { argv: ["cat"], timeoutSeconds: limitSeconds, stdin: variablesFile });

		assert.equal(stdout, "GREETING='it'\\''s here'\n");
	});

	runnerTest("given bytes written to a path, they land at that path", async ({ runner, boxId, folder, written }) => {
		const tokenPath = `${folder}/git-token`;
		const handedToken = "ghs_handed_token";

		await runner.write(boxId, tokenPath, handedToken);

		assert.equal(await written(tokenPath), handedToken);
	});
}

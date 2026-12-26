// How the plugin's own jobs reach a Box (TDD D4): setup, the resume unit, services, the touch, the git token, variables
// and Try it all run through one `BoxRunner`. Cubicle's commands and files APIs never wake a paused Box: it refuses
// with 409. A person's sign-in can't use them, so its jobs go over SSH, which wakes any Box, behind the wake gate.

import { randomUUID } from "node:crypto";
import type { BoxInfo } from "@cubicle-hq/sdk";
import type { CubicleClient } from "./client.ts";
import type { WakeGate } from "./gate.ts";
import { quoted } from "./services.ts";
import type { SshLaunch, SshTarget } from "./ssh.ts";

/** A program and its arguments, run with no shell, ended after `timeoutSeconds`; `root` runs it under sudo. `stdin`
 * reaches the program on its standard input and never in an argv, which Cubicle shows every org member (TDD D4). */
export type Job = { argv: string[]; timeoutSeconds: number; root?: boolean; stdin?: string };

export type JobResult = { exitCode: number; stdout: string; stderr: string };

/** Runs jobs on Boxes and writes files there, as `cubicle`. */
export type BoxRunner = {
	/** Runs `job` on Box `boxId` and waits for it to end; a non-zero exit answers, a timeout throws. */
	run(boxId: string, job: Job): Promise<JobResult>;
	/** Writes `bytes` to `path` on Box `boxId`, so they never appear in a command's argv. */
	write(boxId: string, path: string, bytes: string | Uint8Array): Promise<void>;
};

/** Where the commands transport leaves a job's stdin: tmpfs, which `cubicle`, the files API's user, may write. */
const stdinFolder = "/dev/shm";

// Opens the file named in $0 as stdin and removes it, then runs the job: the bytes never reach the disk, and the file is
// gone before the job starts.
const fromStdinFile = 'exec < "$0" && rm -f "$0" && exec "$@"';

/** Runs jobs through Cubicle's commands API and writes through its files API; needs boxes:exec. */
export function commandsRunner(client: CubicleClient): BoxRunner {
	return {
		async run(boxId, { argv, timeoutSeconds, root = false, stdin }) {
			let command = root ? ["sudo", ...argv] : argv;

			if (stdin !== undefined) {
				const stdinFile = `${stdinFolder}/cubicle-pi-stdin-${randomUUID()}`;
				await client.boxes.files(boxId).write(stdinFile, stdin);
				command = ["sh", "-c", fromStdinFile, stdinFile, ...command];
			}

			const { exitCode, stdout, stderr } = await client.boxes.exec(boxId, command, { timeoutSeconds });

			return { exitCode, stdout, stderr };
		},
		async write(boxId, path, bytes) {
			await client.boxes.files(boxId).write(path, bytes);
		},
	};
}

/** What the SSH transport needs: the gate, the client it reads Boxes with, a Box's target and the ssh launcher. */
export type SshRunnerInput = {
	gate: WakeGate;
	client: CubicleClient;
	targetOf: (box: BoxInfo) => Promise<SshTarget>;
	launch: SshLaunch;
};

/** `timeout`'s exit code for a job past its limit, and how long after asking the job to stop it kills it. */
const timedOut = 124;

const killAfterSeconds = 5;

/** How long a write may take. */
const writeLimitSeconds = 30;

/** How long past a job's own limit the server waits for ssh before it gives up on the connection. */
const connectSeconds = 30;

/** Runs jobs over SSH, each under `timeout` on the Box, and writes from stdin; leaves no entry in Cubicle's history. */
export function sshRunner({ gate, client, targetOf, launch }: SshRunnerInput): BoxRunner {
	// The Box's lock keeps the loop and a person's Pause from pausing it between admit and the job's end (TDD D4).
	const exec = (boxId: string, argv: string[], timeoutSeconds: number, stdin: string | Uint8Array = "") =>
		gate.withBox(boxId, async () => {
			// Background jobs carry no intent, so admit refuses a paused Box instead of letting the gateway wake it (D8).
			const box = await gate.admit(client, boxId);
			const target = await targetOf(box);

			const command = ["timeout", "-k", String(killAfterSeconds), String(timeoutSeconds), ...argv]
				.map(quoted)
				.join(" ");

			const connectedAt = Date.now();
			const result = await launch(target, command, stdin, (timeoutSeconds + connectSeconds) * 1000);

			// Cubicle's own idle pause may have landed between admit and the connect; the plugin's pauses wait for the lock.
			await gate.recheck(client, box, connectedAt);

			// A job's own `timeout`, such as Try it's 30 s limit, exits 124 too, but before the job's limit has passed.
			if (result.exitCode === timedOut && Date.now() - connectedAt >= timeoutSeconds * 1000) {
				throw new Error(`cubicle: a job on box ${boxId} ran past ${timeoutSeconds} s`);
			}

			return result;
		});

	return {
		run: (boxId, { argv, timeoutSeconds, root = false, stdin }) =>
			exec(boxId, root ? ["sudo", ...argv] : argv, timeoutSeconds, stdin),
		async write(boxId, path, bytes) {
			// As the SSH user, `cubicle`, readable by it alone, as the files API writes; a rename swaps it in whole.
			const argv = ["sh", "-c", 'umask 077 && cat > "$1.new" && mv -f "$1.new" "$1"', "sh", path];
			const { exitCode, stderr } = await exec(boxId, argv, writeLimitSeconds, bytes);

			if (exitCode !== 0) {
				throw new Error(`cubicle: writing ${path} on box ${boxId} failed: ${stderr}`);
			}
		},
	};
}

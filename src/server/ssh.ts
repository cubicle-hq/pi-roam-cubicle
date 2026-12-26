// The server's own SSH onto a Box through Cubicle's gateway, as `cubicle`, with the sign-in's key (TDD D4). The gateway
// starts any paused Box it reaches, so callers ask the wake gate first.

import { spawn } from "node:child_process";
import { piEnvDaemons, sshArguments, sshConnection } from "@earendil-works/pi-roam/v1/server";
import type { CubicleTarget } from "../own.ts";
import { connectToBox } from "../shared/ssh-connection.ts";
import type { RelayOpen } from "./relay.ts";
import type { JobResult } from "./runner.ts";

/** The gateway, the Box's ID as the user, the server's key, and the known-hosts file pinning the gateway's host key. */
export type SshTarget = Record<"host" | "user" | "identityFile" | "knownHostsFile" | "hostKeyAlias", string>;

/** Runs shell `command` on `target` with `stdin` piped in, stopped after `limitMs`. Tests swap in a local `sh`. */
export type SshLaunch = (
	target: SshTarget,
	command: string,
	stdin: string | Uint8Array,
	limitMs: number,
) => Promise<JobResult>;

/** What ssh exits with when it can't connect, as opposed to the remote command's own exit code. */
const sshFailed = 255;

export const sshLaunch: SshLaunch = async (target, command, stdin, limitMs) => {
	const { host, user, identityFile, knownHostsFile, hostKeyAlias } = target;
	const known = [`UserKnownHostsFile=${knownHostsFile}`, `HostKeyAlias=${hostKeyAlias}`, "StrictHostKeyChecking=yes"];
	const options = [...known, "BatchMode=yes", "IdentitiesOnly=yes", "IdentityAgent=none", "ConnectTimeout=20"];
	const args = ["-F", "none", "-i", identityFile, ...options.flatMap((option) => ["-o", option])];
	const result = await collect("ssh", [...args, "--", `${user}@${host}`, command], stdin, limitMs);

	if (result.exitCode === sshFailed) {
		throw new Error(`cubicle: ssh to box ${user} failed: ${result.stderr.trim()}`);
	}

	return result;
};

/** Each Box's pi-env path, by Cubicle Box ID, once a connection there named it. */
const daemonPaths = new Map<string, string>();

/** Where pi-env runs on `target`'s Box: pi-env's own connection detects the Box and uploads it there if missing. */
async function daemonOn(target: CubicleTarget) {
	const known = daemonPaths.get(target.user);

	if (known !== undefined) {
		return known;
	}

	const { connection } = connectToBox(target, { sshConnection, piEnvDaemons });

	try {
		const { exe } = await connection.info();

		if (exe === undefined) {
			throw new Error(`cubicle: pi-env on box ${target.user} names no path`);
		}

		daemonPaths.set(target.user, exe);

		return exe;
	} finally {
		await connection.close();
	}
}

/** The relay's way onto a Box: pi-env serving `token` over ssh with the server's key, as `sshConnection` starts it. */
export const relayToBox: RelayOpen = async (target, token) => {
	const daemon = `'${(await daemonOn(target)).replaceAll("'", "'\\''")}'`;
	const launch = `exec "$SHELL" -lc 'exec "$0" "$@"' ${daemon} serve --token ${token}`;

	return spawn("ssh", [...sshArguments(target), launch], { stdio: ["pipe", "pipe", "ignore"] });
};

const textOf = (chunks: Buffer[]) => Buffer.concat(chunks).toString();

/** Runs `program` with `stdin` and waits for its exit; throws if it can't start or outlasts `limitMs`. */
export function collect(program: string, args: string[], stdin: string | Uint8Array, limitMs: number) {
	return new Promise<JobResult>((resolve, reject) => {
		const child = spawn(program, args, { stdio: "pipe", timeout: limitMs });
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];

		child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
		// A program that never reads its stdin closes the pipe early, which is no failure.
		child.stdin.on("error", () => undefined);
		child.stdin.end(stdin);
		child.on("error", reject);
		child.on("close", (code, signal) => {
			if (code === null) {
				reject(new Error(`cubicle: ${program} stopped by ${signal} after ${limitMs} ms`));
			} else {
				resolve({ exitCode: code, stdout: textOf(stdout), stderr: textOf(stderr) });
			}
		});
	});
}

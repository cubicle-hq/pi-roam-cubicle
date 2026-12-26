// The plugin's own work on a Box, through a `BoxRunner` (TDD D4). It never wakes a Box: a paused one refuses.

import type { ProjectVariable } from "../contract.ts";
import type { BoxRunner } from "./runner.ts";
import { quoted, type Service, secretsFolder, serviceScript, servicesTarget, serviceUnit } from "./services.ts";

/** Runs `argv` on Box `boxId` as `cubicle` and waits for it to end; the log holds stdout, then stderr. */
export async function run(runner: BoxRunner, boxId: string, argv: string[], timeoutSeconds: number) {
	const { exitCode, stdout, stderr } = await runner.run(boxId, { argv, timeoutSeconds });

	return { exitCode, log: stdout + stderr };
}

/** How long Try it lets a person's command run, on the Box, and writing variables may take. */
const commandLimitSeconds = 30;

/** How long the runner waits past Try it's own limit, so `timeout` on the Box ends the command first on either transport. */
const tryItMarginSeconds = 10;

/** Runs a person's `command` in a login shell on Box `boxId`, stopped after 30 seconds with exit code 124. */
export const tryIt = (runner: BoxRunner, boxId: string, command: string) =>
	run(
		runner,
		boxId,
		["timeout", `${commandLimitSeconds}s`, "bash", "-lc", command],
		commandLimitSeconds + tryItMarginSeconds,
	);

// Run as root, with the plain variables in shell syntax on stdin: the variables file, a profile script that exports them
// to every login shell, and so to every service's script (`#!/bin/bash -l`), then a restart of the services, which
// started at boot before the Box got its variables and its Environment.
const installVariables = `mkdir -p /etc/cubicle-pi
cat > /etc/cubicle-pi/env
echo "set -a; . /etc/cubicle-pi/env; set +a" > /etc/profile.d/cubicle-pi.sh
[ ! -e /etc/systemd/system/cubicle-pi.target ] || systemctl restart cubicle-pi.target`;

/** Writes `variables` to Box `boxId` for every shell and service, and restarts its services so they read them. */
export async function writeVariables(runner: BoxRunner, boxId: string, variables: ProjectVariable[]) {
	const file = variables.map(({ name, value }) => `${name}=${quoted(value)}\n`).join("");
	const job = { argv: ["sh", "-ec", installVariables], timeoutSeconds: commandLimitSeconds, root: true, stdin: file };
	const { exitCode, stdout, stderr } = await runner.run(boxId, job);

	if (exitCode !== 0) {
		throw new Error(`Writing the project's variables failed: ${stdout}${stderr}`);
	}
}

// Run as root, with service $1's secrets in shell syntax on stdin: into tmpfs, readable by `cubicle` alone, then a
// restart, so the service reads them. Skipped on a Box without the service, and with $2 = missing, on one that has them.
// A service name with a slash names no unit there, so it can't reach another folder.
const installSecrets = `file=${secretsFolder}/$1.env
[ -e "/etc/systemd/system/cubicle-svc-$1.service" ] || exit 0
[ "$2" != missing ] || [ ! -e "$file" ] || exit 0
install -d -o cubicle -g cubicle -m 0700 ${secretsFolder}
(umask 077 && cat > "$file.new") && chown cubicle: "$file.new" && mv -f "$file.new" "$file"
systemctl restart "cubicle-svc-$1.service"`;

type Secrets = { service: string; values: Record<string, string>; onlyIfMissing?: boolean };

/**
 * Writes `values` as service `service`'s secrets on Box `boxId` and restarts it, unless `onlyIfMissing` and it has them.
 * They go on stdin, since Cubicle lists a command's argv to every org member (TDD D4).
 */
export async function writeSecrets(runner: BoxRunner, boxId: string, { service, values, onlyIfMissing }: Secrets) {
	const entries = Object.entries(values);

	// The service's script runs the file in a shell, so a name must be no more than a name.
	if (entries.some(([name]) => !/^[A-Za-z_]\w*$/.test(name))) {
		throw new Error(`${service}'s secrets need variable names, not ${Object.keys(values).join(", ")}`);
	}

	const file = entries.map(([name, value]) => `${name}=${quoted(value)}\n`).join("");
	const argv = ["sh", "-ec", installSecrets, "sh", service, onlyIfMissing ? "missing" : "replace"];
	const { exitCode, stdout, stderr } = await runner.run(boxId, { argv, timeoutSeconds: 60, root: true, stdin: file });

	if (exitCode !== 0) {
		throw new Error(`Writing ${service}'s secrets failed: ${stdout}${stderr}`);
	}
}

// Run as root: stops each service that has secrets, so its memory drops them, then overwrites and removes its file.
// Whether tmpfs's freed pages still hold them inside a memory snapshot is untested (R2.15).
const removeSecrets = `for file in ${secretsFolder}/*.env; do
	[ -e "$file" ] || continue
	systemctl stop "cubicle-svc-$(basename "$file" .env).service"
	shred -u "$file"
done`;

/** Stops the services on Box `boxId` that have secrets and removes those, as a memory snapshot must not keep them. */
export async function clearSecrets(runner: BoxRunner, boxId: string) {
	const job = { argv: ["sh", "-ec", removeSecrets], timeoutSeconds: 60, root: true };
	const { exitCode, stdout, stderr } = await runner.run(boxId, job);

	if (exitCode !== 0) {
		throw new Error(`Removing the services' secrets failed: ${stdout}${stderr}`);
	}
}

/** Removes `paths` on Box `boxId` as root, so no snapshot or copy of it carries them; a path already gone passes. */
export async function removePaths(runner: BoxRunner, boxId: string, paths: readonly string[]) {
	const job = { argv: ["rm", "-rf", "--", ...paths], timeoutSeconds: 60, root: true };
	const { exitCode, stdout, stderr } = await runner.run(boxId, job);

	if (exitCode !== 0) {
		throw new Error(`Removing ${paths.join(", ")} failed: ${stdout}${stderr}`);
	}
}

/** Where a Box keeps its git token: `/run` is tmpfs, so the token never reaches the disk or a disk snapshot. */
export const gitTokenPath = "/run/cubicle-pi/git-token";

// What git runs for github.com credentials: it answers with GitHub's App user and the token in `gitTokenPath`.
const credentialHelper = `!f() { test "$1" = get && echo username=x-access-token && echo "password=$(cat ${gitTokenPath})"; }; f`;

// Run as root: the token folder, owned by `cubicle`, who the files API writes as; the helper in /etc/gitconfig.
const installHelper = `install -d -o cubicle -g cubicle -m 0700 /run/cubicle-pi
git config --system --replace-all credential.https://github.com.helper "$1"`;

/** Hands `token` to Box `boxId` for git. It goes as a file, since a command's argv is listed with it. */
export async function handToken(runner: BoxRunner, boxId: string, token: string) {
	const { exitCode, log } = await run(runner, boxId, ["sudo", "sh", "-ec", installHelper, "sh", credentialHelper], 30);

	if (exitCode !== 0) {
		throw new Error(`Setting up git's credential helper failed: ${log}`);
	}

	await runner.write(boxId, gitTokenPath, token);
}

// Runs the repo's .agents/resume as `cubicle` at every boot, so a Box made from the snapshot, or started after a Stop,
// resumes without the Pi (R1.13). A wake from a memory pause isn't a boot: its processes carry on as they were.
const resumeUnit = `[Unit]
Description=Runs the repo's .agents/resume
ConditionPathExists=/home/cubicle/repo/.agents/resume
Wants=network-online.target
After=network-online.target
[Service]
Type=oneshot
User=cubicle
WorkingDirectory=/home/cubicle/repo
ExecStartPre=/bin/chmod +x /home/cubicle/repo/.agents/resume
ExecStart=/home/cubicle/repo/.agents/resume
[Install]
WantedBy=multi-user.target
`;

const installResumeUnit = `printf %s "$1" > /etc/systemd/system/cubicle-pi-resume.service
systemctl daemon-reload
systemctl enable cubicle-pi-resume.service`;

/** Installs `cubicle-pi-resume.service` on Box `boxId`; it first runs at the next boot. */
export async function installResume(runner: BoxRunner, boxId: string) {
	const { exitCode, log } = await run(runner, boxId, ["sudo", "sh", "-ec", installResumeUnit, "sh", resumeUnit], 30);

	if (exitCode !== 0) {
		throw new Error(`Installing the resume unit failed: ${log}`);
	}
}

// Writes the target, then each service's script and unit from "name unit script" triples, and enables them all.
const installServiceUnits = `mkdir -p /etc/cubicle-pi/svc
printf %s "$1" > /etc/systemd/system/cubicle-pi.target
units=cubicle-pi.target; shift
while [ $# -gt 0 ]; do
	printf %s "$3" > "/etc/cubicle-pi/svc/$1.sh"
	chmod 0755 "/etc/cubicle-pi/svc/$1.sh"
	printf %s "$2" > "/etc/systemd/system/cubicle-svc-$1.service"
	units="$units cubicle-svc-$1.service"; shift 3
done
systemctl daemon-reload && systemctl enable $units`;

/** Installs `services` on Box `boxId` under `cubicle-pi.target`, enabled, so they start at the next boot. */
export async function installServices(runner: BoxRunner, boxId: string, services: Service[]) {
	const files = services.flatMap((service) => [service.name, serviceUnit(service), serviceScript(service)]);
	const argv = ["sudo", "sh", "-ec", installServiceUnits, "sh", servicesTarget, ...files];
	const { exitCode, log } = await run(runner, boxId, argv, 30);

	if (exitCode !== 0) {
		throw new Error(`Installing the services failed: ${log}`);
	}
}

// Run as root: the setup script goes in /run, which no disk snapshot keeps, and runs as `cubicle` in its own unit. The
// unit outlives this command and any SSH connection, and stays once it ends, so its result can still be read (TDD D10).
const startSetupUnit = `printf %s "$2" > "/run/$1.sh"
systemd-run --quiet --unit "$1" --uid cubicle -p Type=exec -p RemainAfterExit=yes -p RuntimeMaxSec="$3" /bin/sh "/run/$1.sh"`;

/** Starts `script` in unit `unit` on Box `boxId` and returns once it runs; the unit stops it after `limitSeconds`. */
export async function startSetup(runner: BoxRunner, boxId: string, unit: string, script: string, limitSeconds: number) {
	const argv = ["sudo", "sh", "-ec", startSetupUnit, "sh", unit, script, String(limitSeconds)];
	const { exitCode, log } = await run(runner, boxId, argv, 30);

	if (exitCode !== 0) {
		throw new Error(`Starting the setup failed: ${log}`);
	}
}

// Run as root, for the journal: five name=value lines of the unit's state, in systemd's order, then the commit the
// clone printed as a sixth, then the end of the unit's journal.
const readSetupUnit = `systemctl show -p LoadState -p ActiveState -p SubState -p Result -p ExecMainStatus "$1"
echo "Head=$(journalctl -q -u "$1" -o cat --no-pager | sed -n 's/^Head: //p' | head -n 1)"
journalctl -q -u "$1" -o cat --no-pager -n 200`;

const stateLines = 6;

/** Whether the setup in unit `unit` on Box `boxId` started, runs or passed, and what it printed. */
export async function setupState(runner: BoxRunner, boxId: string, unit: string) {
	const { exitCode, log } = await run(runner, boxId, ["sudo", "sh", "-ec", readSetupUnit, "sh", unit], 30);

	if (exitCode !== 0) {
		throw new Error(`Reading the setup's state failed: ${log}`);
	}

	const lines = log.split("\n");

	const nameAndValue = (line: string): [string, string] => [
		line.slice(0, line.indexOf("=")),
		line.slice(line.indexOf("=") + 1),
	];

	const state = new Map(lines.slice(0, stateLines).map(nameAndValue));

	return {
		started: state.get("LoadState") === "loaded",
		running: state.get("ActiveState") === "activating" || state.get("SubState") === "running",
		/** With RemainAfterExit, a setup that exited 0 stays active; any other end leaves it failed. */
		passed: state.get("ActiveState") === "active",
		exitCode: Number(state.get("ExecMainStatus")),
		timedOut: state.get("Result") === "timeout",
		head: state.get("Head") ?? "",
		log: lines.slice(stateLines).join("\n"),
	};
}

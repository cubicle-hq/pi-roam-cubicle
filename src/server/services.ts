// Services from the repo's .amp/services.yaml (PRD D10, TDD D11). Each runs as a systemd unit that runs a generated
// script, so `%` and `;` mean what a shell means (R2.14); the unit restarts it within a second of any exit (R2.13).

import { map, str, unknown } from "@earendil-works/pi-roam/v1";
import { parse } from "yaml";
import { fits } from "../shared/fits.ts";
import type { CubicleClient } from "./client.ts";
import type { BoxRunner } from "./runner.ts";

type Env = Record<string, string>;

/** A service as a Box runs it. */
export type Service = { name: string; command: string; cwd: string; port: number | undefined; env: Env };

// Amp's fields this plugin reads, though it doesn't use health, portal or portals yet; it names any other as skipped.
const readFields = new Set(["command", "cwd", "port", "env", "platforms", "health", "portal", "portals"]);

/** A YAML mapping, and a YAML string. */
const Mapping = map(unknown());

const Text = str();

const isPort = (value: unknown): value is number =>
	Number.isInteger(value) && Number(value) >= 1 && Number(value) <= 65535;

const isPlatforms = (value: unknown): value is ("linux" | "darwin")[] =>
	Array.isArray(value) && value.length > 0 && value.every((each) => each === "linux" || each === "darwin");

const invalid = (reason: string) => new Error(`.amp/services.yaml: ${reason}.`);

/** A service's name: lowercase letters, numbers and hyphens, up to 32. */
export const serviceName = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** The Linux services in `text`, and what of the file they leave out, one line each. Throws if the file is invalid. */
export function parseServices(text: string) {
	const file: unknown = parse(text);

	if (!fits(Mapping, file) || !fits(Mapping, file.services) || Object.keys(file.services).length === 0) {
		throw invalid("it needs a nonempty services mapping");
	}

	const services: Service[] = [];
	const skipped: string[] = [];

	for (const [name, fields] of Object.entries(file.services)) {
		if (!serviceName.test(name)) {
			throw invalid(`"${name}" isn't a service name: lowercase letters, numbers and hyphens, up to 32`);
		}

		if (!fits(Mapping, fields) || !fits(Text, fields.command) || fields.command.trim() === "") {
			throw invalid(`${name} needs a command`);
		}

		const { command, cwd = "", port, env = {}, platforms = ["linux"] } = fields;

		if (!isPlatforms(platforms)) {
			throw invalid(`${name}'s platforms must list linux, darwin or both`);
		}

		if (!platforms.includes("linux")) {
			skipped.push(`${name}: runs only on ${platforms.join(", ")}`);
			continue;
		}

		if (!fits(Text, cwd) || cwd.startsWith("/") || cwd.split("/").includes("..")) {
			throw invalid(`${name}'s cwd must be a folder inside the repo`);
		}

		if (port !== undefined && !isPort(port)) {
			throw invalid(`${name}'s port must be a number from 1 to 65535`);
		}

		if (!fits(Mapping, env)) {
			throw invalid(`${name}'s env must be a mapping`);
		}

		const kept: Env = {};

		for (const [key, value] of Object.entries(env)) {
			if (!/^[A-Za-z_]\w*$/.test(key) || /^(PORT|PUBLIC_URL|AMP_THREAD_ID)$/.test(key) || !fits(Text, value)) {
				throw invalid(`${name}'s env ${key} must be a string, and not PORT, PUBLIC_URL or AMP_THREAD_ID`);
			}

			if (value.includes("${services.")) {
				skipped.push(`${name}: env ${key}, which names another service's URL`);
			} else {
				kept[key] = value;
			}
		}

		if (port === undefined && (fields.portal !== undefined || fields.health !== undefined)) {
			skipped.push(`${name}: a port Amp would pick; give it a port`);
		}

		for (const field of Object.keys(fields)) {
			if (!readFields.has(field)) {
				skipped.push(`${name}: ${field}`);
			}
		}

		services.push({ name, command, cwd, port, env: kept });
	}

	return { services, skipped };
}

/** `text` as one word in a shell. */
export const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** Starts every service at boot. */
export const servicesTarget = `[Unit]
Description=Services from the repo's .amp/services.yaml
[Install]
WantedBy=multi-user.target
`;

/** Where a Box keeps other plugins' secrets for their services, one `<service>.env` each: tmpfs, so never on disk. */
export const secretsFolder = "/run/cubicle-pi/secrets";

// A service's script: a login shell, so it reads the Box's Environment from /etc/profile.d as Amp's services do; a delay
// that doubles, up to a minute, while it keeps exiting within 30 s (systemd 252 has no RestartSteps); the command. Its
// secrets, if another plugin gave any, come before the delay.
export function serviceScript({ name, command, cwd, port, env }: Service) {
	const exports = Object.entries(env);

	if (port !== undefined) {
		exports.push(["PORT", String(port)]);
	}

	return `#!/bin/bash -l
${exports.map(([key, value]) => `export ${key}=${quoted(value)}\n`).join("")}secrets=${secretsFolder}/${name}.env
[ ! -e "$secrets" ] || { set -a; . "$secrets"; set +a; }
state="$RUNTIME_DIRECTORY/last-start"
read -r last delay 2>/dev/null < "$state" || last=0 delay=0
if [ $(($(date +%s) - last)) -lt 30 ]; then delay=$((delay > 30 ? 60 : delay ? delay * 2 : 1)); else delay=0; fi
sleep "$delay"
echo "$(date +%s) $delay" > "$state"
cd /home/cubicle/repo/${quoted(cwd)} || exit 1
${command}
`;
}

/** A service's unit: it runs the script as `cubicle`, again a second after any exit, however often. */
export const serviceUnit = ({ name }: Service) => `[Unit]
Description=${name}, from the repo's .amp/services.yaml
PartOf=cubicle-pi.target
StartLimitIntervalSec=0
[Service]
User=cubicle
ExecStart=/etc/cubicle-pi/svc/${name}.sh
Restart=always
RestartSec=1
RuntimeDirectory=cubicle-svc-${name}
RuntimeDirectoryPreserve=yes
[Install]
WantedBy=cubicle-pi.target
`;

const servicesFile = "/home/cubicle/repo/.amp/services.yaml";

/** Prints the repo's .amp/services.yaml, or nothing when the repo has none. */
export const readServicesFile = `test ! -e ${servicesFile} || cat ${servicesFile}`;

/**
 * Gives each service port on Box `boxId` a private preview, which only org members and holders of its token reach. Reads
 * the services file on the Box, which comes from the project snapshot. Returns the previews, tokens included.
 */
export async function openServicePreviews(runner: BoxRunner, client: CubicleClient, boxId: string) {
	const { stdout } = await runner.run(boxId, { argv: ["sh", "-c", readServicesFile], timeoutSeconds: 30 });

	if (stdout.trim() === "") {
		return [];
	}

	const ports = parseServices(stdout).services.flatMap(({ port }) => (port === undefined ? [] : [port]));

	return Promise.all(ports.map((port) => client.boxes.previews(boxId).create(port)));
}

/** A service shows as unhealthy once systemd restarts it this many times in 10 minutes (R1.23). */
const unhealthyRestarts = 5;

// Prints "name restarts recent state" per installed service: systemd's count of restarts after an exit since the service
// was last started by hand, how many restarts systemd logged in the last 10 minutes, and whether it runs now. Each
// property has its own `systemctl show`, since several `-p` print in systemd's order, not the order asked.
const readRestarts = `for script in /etc/cubicle-pi/svc/*.sh; do
	[ -e "$script" ] || continue
	name=$(basename "$script" .sh)
	unit="cubicle-svc-$name.service"
	recent=$(journalctl -q -o cat -u "$unit" --since=-10min | grep -c "Scheduled restart job")
	echo "$name $(systemctl show -p NRestarts --value "$unit") $recent $(systemctl show -p ActiveState --value "$unit")"
done`;

/** Whether a service runs (systemd's ActiveState), how often systemd restarted it, and whether that makes it unhealthy. */
export type ServiceHealth = { name: string; state: string; restarts: number; recentRestarts: number; healthy: boolean };

/** The health of each service installed on Box `boxId`. A paused Box refuses, since commands never wake one. */
export async function serviceHealth(runner: BoxRunner, boxId: string): Promise<ServiceHealth[]> {
	const job = { argv: ["sh", "-c", readRestarts], timeoutSeconds: 30, root: true };
	const { exitCode, stdout, stderr } = await runner.run(boxId, job);

	if (exitCode !== 0) {
		throw new Error(`Reading the services' restarts failed: ${stdout}${stderr}`);
	}

	return [...stdout.matchAll(/^(\S+) (\d+) (\d+) (\S+)$/gm)].map(([, name = "", restarts, recent, state = ""]) => {
		// A start by hand resets systemd's count but not the log, so the count caps the log's.
		const recentRestarts = Math.min(Number(recent), Number(restarts));

		return { name, state, restarts: Number(restarts), recentRestarts, healthy: recentRestarts < unhealthyRestarts };
	});
}

/** Runs `argv` as root on Box `boxId`, ending with service `name`'s unit, and returns its output; throws if it fails. */
async function onUnit(runner: BoxRunner, boxId: string, name: string, argv: string[], failure: string) {
	if (!serviceName.test(name)) {
		throw new Error(`"${name}" isn't a service name`);
	}

	const unit = `cubicle-svc-${name}.service`;
	const job = { argv: [...argv, unit], timeoutSeconds: 60, root: true };
	const { exitCode, stdout, stderr } = await runner.run(boxId, job);

	if (exitCode !== 0) {
		throw new Error(`${failure} ${name} failed: ${stdout}${stderr}`);
	}

	return stdout;
}

/** Restarts service `name` on Box `boxId`. A paused Box refuses, so the caller wakes it first. */
export const restartService = (runner: BoxRunner, boxId: string, name: string) =>
	onUnit(runner, boxId, name, ["systemctl", "restart"], "Restarting");

// Restarts the unit in $1 if the Box has it: a copy of a Box made before a plugin added its service has none.
const restartIfThere = 'if systemctl cat "$1" >/dev/null 2>&1; then systemctl restart "$1"; fi';

/** Restarts service `name` on Box `boxId` if it's installed there. A paused Box refuses, so the caller wakes it first. */
export const restartIfInstalled = (runner: BoxRunner, boxId: string, name: string) =>
	onUnit(runner, boxId, name, ["sh", "-c", restartIfThere, "sh"], "Restarting");

const lastLogLines = ["journalctl", "-q", "--no-pager", "-o", "short-iso", "-n", "100", "-u"];

/** Service `name`'s last 100 log lines on Box `boxId`, oldest first. A paused Box refuses, so the caller wakes it first. */
export const serviceLogs = (runner: BoxRunner, boxId: string, name: string) =>
	onUnit(runner, boxId, name, lastLogLines, "Reading the logs of");

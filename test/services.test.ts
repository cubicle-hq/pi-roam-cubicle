// Services from .amp/services.yaml: what the plugin reads and skips, and the script and unit each service runs as.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { Cubicle } from "@cubicle-hq/sdk";
import { commandsRunner } from "../src/server/runner.ts";
import { parseServices, type Service, serviceHealth, serviceScript, serviceUnit } from "../src/server/services.ts";
import { fakeCubicle } from "./fake-cubicle.ts";

const webService = { name: "web", command: "npm run dev", cwd: "app", port: undefined, env: {} };

/** Writes `service`'s script into a temp folder standing in for the Box's repo and runtime folder; `start` runs it. */
function scriptOnDisk(service: Service) {
	const folder = mkdtempSync(join(tmpdir(), "service-"));
	writeFileSync(join(folder, "web.sh"), serviceScript(service).replace("/home/cubicle/repo/", `${folder}/`));

	return () => {
		const output = execFileSync("bash", [join(folder, "web.sh")], { env: { RUNTIME_DIRECTORY: folder } });
		const delay = readFileSync(join(folder, "last-start"), "utf8").split(/\s/)[1];

		return { output: output.toString(), delay };
	};
}

test("given a command with %T, a ; and env with a quote, its script runs both statements as a shell would", () => {
	const command = `printf '%s\\n' '%T' "$MODE on $PORT"; echo second`;
	const start = scriptOnDisk({ ...webService, command, cwd: "", port: 3000, env: { MODE: "it's dev" } });

	assert.equal(start().output, "%T\nit's dev on 3000\nsecond\n");
});

test("given a service that keeps exiting at once, each start waits twice as long as the one before", () => {
	const start = scriptOnDisk({ ...webService, command: "true", cwd: "" });
	const delaysInSeconds = [start().delay, start().delay, start().delay];

	assert.deepEqual(delaysInSeconds, ["0", "1", "2"]);
});

test("given a service, its unit runs the script, not the command, again a second after any exit", () => {
	for (const line of ["ExecStart=/etc/cubicle-pi/svc/web.sh", "Restart=always", "RestartSec=1"]) {
		assert.match(serviceUnit(webService), new RegExp(`^${line}$`, "m"));
	}

	assert.doesNotMatch(serviceUnit(webService), /npm run dev/);
});

test("given fields the plugin can't honour, it runs what it can and names each skipped field", () => {
	const file = `services:
  web:
    command: npm run dev
    portal: true
    review: false
    env:
      API_URL: \${services.api.publicURL}
      MODE: development
  simulator:
    command: ./serve-ios
    platforms: [darwin]
`;

	const { services, skipped } = parseServices(file);

	assert.deepEqual(services, [
		{ name: "web", command: "npm run dev", cwd: "", port: undefined, env: { MODE: "development" } },
	]);
	assert.deepEqual(skipped, [
		"web: env API_URL, which names another service's URL",
		"web: a port Amp would pick; give it a port",
		"web: review",
		"simulator: runs only on darwin",
	]);
});

const invalidFiles = [
	{ problem: "a service without a command", file: "services:\n  web:\n    cwd: app\n" },
	{ problem: "a cwd outside the repo", file: "services:\n  web:\n    command: run\n    cwd: ../up\n" },
	{ problem: "env setting PORT", file: "services:\n  web:\n    command: run\n    env:\n      PORT: '1'\n" },
];

for (const { problem, file } of invalidFiles) {
	test(`given a file with ${problem}, parsing refuses it`, () => {
		assert.throws(() => parseServices(file), /^Error: \.amp\/services\.yaml: /);
	});
}

let cubicle: Awaited<ReturnType<typeof fakeCubicle>> | undefined;

afterEach(() => cubicle?.close());

/** The health read from a Box whose restart command prints `printed`, as a Box with web installed would. */
async function healthOfWeb({ printed }: { printed: string }) {
	const connection = { id: "connection-1", applicationId: "pi-roam", org: { name: "acme" }, permissions: [] };
	// A UUID, since the SDK reads any other reference as a Box name in the org.
	const box = { id: "11111111-1111-4111-8111-111111111111", name: "chat-box", size: "small", state: "running" };
	const stdoutOf = (argv: string[]) => (argv.join(" ").includes("NRestarts") ? printed : "");
	cubicle = await fakeCubicle({ connection, boxes: [box], stdoutOf });
	const client = new Cubicle({ apiUrl: cubicle.url, apiKey: cubicle.apiKey, org: connection.org.name });

	return serviceHealth(commandsRunner(client), box.id);
}

const restartCases = [
	{
		given: "web restarted 7 times, 6 in the last 10 minutes",
		printed: "web 7 6 activating\n",
		expected: { name: "web", state: "activating", restarts: 7, recentRestarts: 6, healthy: false },
	},
	{
		given: "web restarted 7 times, none in the last 10 minutes",
		printed: "web 7 0 active\n",
		expected: { name: "web", state: "active", restarts: 7, recentRestarts: 0, healthy: true },
	},
	{
		given: "web started by hand after 6 restarts in the last 10 minutes, and restarted once since",
		printed: "web 1 7 active\n",
		expected: { name: "web", state: "active", restarts: 1, recentRestarts: 1, healthy: true },
	},
];

for (const { given, printed, expected } of restartCases) {
	test(`given ${given}, it reads as ${expected.healthy ? "healthy" : "unhealthy"}`, async () => {
		assert.deepEqual(await healthOfWeb({ printed }), [expected]);
	});
}

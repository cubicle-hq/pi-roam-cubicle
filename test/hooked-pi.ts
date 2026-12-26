// The plugin staged as a Pi loads it, a stand-in plugin that registers a readiness check, a service and its secret, a
// setup step, a cleanup path, an egress host and a Box event listener through the public `contract.server`, and a Pi
// signed in to Cubicle with one Box attached, for the Box hooks' tests.

import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, until, Workspace } from "@earendil-works/pi-roam/v1";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { owner, type TestServer } from "@earendil-works/pi-roam/v1/testing";
import { CubicleAccount, type CubicleAccountId, CubicleBox, type CubicleBoxId } from "../src/contract.ts";
import { CubicleStore } from "../src/server/store.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** Narrows a thing ID to its kind's ID, which Pi Roam's own types don't carry. */
function assertThingOf<Id extends string>(thing: string | undefined): asserts thing is Id {
	assert.ok(thing);
}

/** The plugin's files and its runtime dependencies, without the test's own Pi Roam. */
export async function stagePlugin() {
	const plugin = await mkdtemp(join(tmpdir(), "cubicle-hooks-plugin-"));

	for (const entry of await readdir(ROOT)) {
		if (entry !== "node_modules" && entry !== "test" && !entry.startsWith(".")) {
			await cp(join(ROOT, entry), join(plugin, entry), { recursive: true });
		}
	}

	for (const dependency of ["@cubicle-hq", "yaml"]) {
		await cp(join(ROOT, "node_modules", dependency), join(plugin, "node_modules", dependency), { recursive: true });
	}

	return plugin;
}

/** The stand-in's service, and the secret it gives that service. */
export const standInService = { name: "standin-agent", command: "exec standin-agent --serve" };

export const standInSecret = { STANDIN_TOKEN: "standin-token-value" };

/** The stand-in's setup step, the path no copy may carry, and the host it reaches. */
export const standInSetupStep = { name: "install-standin", script: "mkdir -p ~/.standin && hostname > ~/.standin/id" };

export const standInCleanupPath = "/home/cubicle/.standin/id";

export const standInEgressHost = "api.standin.example.com";

/** How the name of a Box whose delete the stand-in's listener refuses starts. */
export const standInKeepsBoxNamed = "standin-keeps-this";

/** What the stand-in's listener heard, as `<event> <Cubicle Box ID>` lines, oldest first; none before its first event. */
export const standInHeard = async (standIn: string) =>
	(await readFile(join(standIn, "events.log"), "utf8").catch(() => "")).split("\n").filter((line) => line !== "");

/**
 * Stages, beside `plugin`, a stand-in whose check `readyCheck` passes once `readyCommand` exits 0 on the Box, and which
 * contributes `standInService` with `standInSecret`, `standInSetupStep`, `standInCleanupPath` and `standInEgressHost`.
 * Its listener logs each event for `standInHeard`, and refuses to delete a Box whose name starts `standInKeepsBoxNamed`.
 */
export async function stageStandIn(
	plugin: string,
	{ readyCheck = "standin.ready", readyCommand = ["true"] }: { readyCheck?: string; readyCommand?: string[] } = {},
) {
	const standIn = `${plugin}-standin`;
	const contract = join(standIn, "node_modules/@cubicle-hq/pi-roam-cubicle");

	const manifest = {
		name: "test.standin",
		version: "1.0.0",
		title: "Stand-in",
		description: "Checks a Box",
		icon: "cloud",
	};

	const dependencies = { "@cubicle-hq/pi-roam-cubicle": "1.1.1" };

	await mkdir(join(contract, "src"), { recursive: true });
	await mkdir(join(standIn, "src"));

	for (const file of ["contract.ts", "contract.server.ts", "plugin.ts", "messages.ts"]) {
		await cp(join(ROOT, "src", file), join(contract, "src", file));
	}

	await cp(join(ROOT, "package.json"), join(contract, "package.json"));
	await writeFile(join(standIn, "plugin.json"), JSON.stringify({ ...manifest, requires: ["cubicle.boxes"] }));
	await writeFile(
		join(standIn, "package.json"),
		JSON.stringify({ name: "test-standin", type: "module", dependencies }),
	);
	await writeFile(
		join(standIn, "src/plugin.ts"),
		'import { plugin } from "@earendil-works/pi-roam/v1"; plugin("test.standin");',
	);
	await writeFile(
		join(standIn, "src/server.ts"),
		`import { appendFile } from "node:fs/promises";
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { BoxCleanupPaths, BoxEgressHosts, BoxEvents, BoxReadiness, BoxSecrets, BoxServices, BoxSetupSteps } from "@cubicle-hq/pi-roam-cubicle/contract.server";
const heard = (line: string) => appendFile(${JSON.stringify(join(standIn, "events.log"))}, line + "\\n");
export default defineFacet((_host, self) => {
	self.contribute(BoxEvents, [{
		after: ({ kind, box }) => heard(kind + " " + box.boxId),
		beforeDelete: async (box) => {
			await heard("beforeDelete " + box.boxId);
			if (box.name.startsWith(${JSON.stringify(standInKeepsBoxNamed)})) throw new Error("the stand-in still needs this Box");
		},
	}]);
	self.contribute(BoxReadiness, [{
		name: ${JSON.stringify(readyCheck)},
		check: async (_box, run) => (await run(${JSON.stringify(readyCommand)})).exitCode === 0,
	}]);
	self.contribute(BoxServices, [${JSON.stringify(standInService)}]);
	self.contribute(BoxSetupSteps, [${JSON.stringify(standInSetupStep)}]);
	self.contribute(BoxCleanupPaths, [${JSON.stringify(standInCleanupPath)}]);
	self.contribute(BoxEgressHosts, [${JSON.stringify(standInEgressHost)}]);
	self.contribute(BoxSecrets, [{ service: "${standInService.name}", values: async () => (${JSON.stringify(standInSecret)}) }]);
});`,
	);

	return standIn;
}

/** Signs the Pi in with `apiKey` and attaches Cubicle Box `boxRef` at Pi; answers its machine. */
export async function attachAtPi(server: TestServer, { apiKey, boxRef }: { apiKey: string; boxRef: string }) {
	return server.host.root(
		async (c) => {
			const pi = await (await c.get(Things, {})).pi({}, c);
			// The API key goes into Pi's file vault, which seeds after the server starts.
			await until((await c.get(OneThing, { kind: FileVaultKind.name })).thing, (v) => v !== "", c);
			const account = (await (await c.get(CubicleStore, {})).meta.get("default", c))?.activeAccount;

			// The store seeds the active account with the CubicleAccount thing's ID.
			assertThingOf<CubicleAccountId>(account);

			const { configure } = await c.get(CubicleAccount.contract, { workspace: pi, thing: account });
			const { makeThing } = await c.get(Workspace, { workspace: pi });

			assert.ok(configure && makeThing);
			await configure({ apiKey }, c);

			const input = { kind: CubicleBox.name, name: "Hooked Box", input: { mode: "attach", boxRef } };
			const { thing } = await makeThing(input, c);

			assertThingOf<CubicleBoxId>(thing);

			return thing;
		},
		ctx,
		{ principal: await owner(server, ctx) },
	);
}

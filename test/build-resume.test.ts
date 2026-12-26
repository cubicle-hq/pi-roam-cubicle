// A build a Pi restart cuts off carries on at its saved phase, through the Build member and the server's own job, which
// also installs other plugins' services, runs their setup steps and removes their cleanup paths.

import assert from "node:assert/strict";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, until, Workspace, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { ids, owner, type TestServer, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { CubicleAccount, CubicleProject, type CubicleProjectId } from "../src/contract.ts";
import { CubicleStore } from "../src/server/store.ts";
import { type FakeSnapshot, fakeCubicle, setupUnit } from "./fake-cubicle.ts";
import { stageStandIn, standInCleanupPath, standInEgressHost } from "./hooked-pi.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

const connection = { id: "connection-1", applicationId: "pi-roam", org: { name: "acme" }, permissions: ["boxes:exec"] };

const helloWorld = { repo: "octocat/Hello-World", branch: "master" };

// Enough refusals that the build still waits to delete its builder when the Pi restarts.
const refusalsUntilRestart = 1000;

let server: TestServer | undefined;

let cubicle: Awaited<ReturnType<typeof fakeCubicle>> | undefined;

let staged: string[] = [];

afterEach(async () => {
	await server?.close(ctx);
	await cubicle?.close();
	await Promise.all(staged.map((dir) => rm(dir, { recursive: true, force: true })));
	delete process.env.CUBICLE_API_URL;
});

/** The plugin as a Pi loads it: its files and the Cubicle SDK, without the test's own Pi Roam. */
async function stagePlugin() {
	const dir = await mkdtemp(join(tmpdir(), "cubicle-build-plugin-"));

	for (const entry of await readdir(ROOT)) {
		if (entry === "node_modules" || entry === "test" || entry.startsWith(".")) {
			continue;
		}

		await cp(join(ROOT, entry), join(dir, entry), { recursive: true });
	}

	await cp(join(ROOT, "node_modules/@cubicle-hq"), join(dir, "node_modules/@cubicle-hq"), { recursive: true });
	await cp(join(ROOT, "node_modules/yaml"), join(dir, "node_modules/yaml"), { recursive: true });

	return dir;
}

type ProjectAt = { on: TestServer; pi: WorkspaceId; thing: CubicleProjectId; phase: string };

/** Hello World's project settings once its build reached `phase` on server `on`. */
async function projectAt({ on, pi, thing, phase }: ProjectAt) {
	const me = await owner(on, ctx);

	return on.host.root(
		async (c) => {
			const { settings } = await c.get(CubicleProject.contract, { workspace: pi, thing });
			assert.ok(settings);
			await until(settings, (value) => value.build.phase === phase, within(phase, c));

			return settings.value;
		},
		ctx,
		{ principal: me },
	);
}

/** Starts a Pi with the plugin, and the stand-in plugin if `withStandIn`, on `fake`'s org API key, and Hello World's build there. */
async function buildOnPi(fake: NonNullable<typeof cubicle>, { withStandIn = false } = {}) {
	cubicle = fake;
	process.env.CUBICLE_API_URL = fake.url;
	const plugin = await stagePlugin();
	staged = withStandIn ? [plugin, await stageStandIn(plugin)] : [plugin];
	const firstServer = await testServer({ plugins: staged }, ctx);
	server = firstServer;
	const me = await owner(firstServer, ctx);
	const pi = await firstServer.host.root(async (c) => (await c.get(Things, {})).pi({}, c), ctx);
	// The API key goes into Pi's file vault, which seeds after the server starts.
	await firstServer.host.root(async (c) => {
		const vault = await c.get(OneThing, { kind: FileVaultKind.name });
		await until(vault.thing, (vaultThing) => vaultThing !== "", within("the file vault", c));
	}, ctx);

	const thing = await firstServer.host.root(
		async (c) => {
			const account = (await (await c.get(CubicleStore, {})).meta.get("default", c))?.activeAccount;

			const cubicleAccount = await c.get(CubicleAccount.contract, {
				workspace: pi,
				thing: ids.thing(account ?? "", CubicleAccount),
			});

			const { makeThing } = await c.get(Workspace, { workspace: pi });
			assert.ok(cubicleAccount.configure && makeThing);
			await cubicleAccount.configure({ apiKey: fake.apiKey }, c);
			const made = await makeThing({ kind: CubicleProject.name, name: "Hello World", input: {} }, c);

			const project = await c.get(CubicleProject.contract, {
				workspace: pi,
				thing: ids.thing(made.thing, CubicleProject),
			});

			assert.ok(project.change && project.build);
			await project.change(helloWorld, c);
			await project.build({}, c);

			return ids.thing(made.thing, CubicleProject);
		},
		ctx,
		{ principal: me },
	);

	return { firstServer, pi, thing };
}

test("given a build waiting to delete its builder when the Pi restarts, it ends ready on its first builder and snapshot", async () => {
	const fake = await fakeCubicle({
		connection,
		deletesRefusedWhileUploading: refusalsUntilRestart,
		stdoutOf: setupUnit().stdoutOf,
	});

	const { firstServer, pi, thing } = await buildOnPi(fake);
	await projectAt({ on: firstServer, pi, thing, phase: "deleting" });

	const restarted = await firstServer.restart(ctx);
	server = restarted;
	fake.refuseDeletes(0);
	const project = await projectAt({ on: restarted, pi, thing, phase: "ready" });

	assert.equal(fake.made.length, 1);
	assert.deepEqual(fake.boxes, []);
	assert.deepEqual(fake.snapshots, [{ id: project.snapshot, name: `pi-roam-${thing}`, includeMemory: false }]);
});

test("given a Pi restart while setup runs, the build reads the same setup unit after the restart and setup starts once", async () => {
	const setupOutput = "Head: 7fd1a60b01f91b314f59955a4e4d4e80d8edf11d\ninstalling\n";
	const setup = setupUnit({ running: true, log: setupOutput });
	const { firstServer, pi, thing } = await buildOnPi(await fakeCubicle({ connection, stdoutOf: setup.stdoutOf }));
	await setup.started;

	server = await firstServer.restart(ctx);
	setup.end();
	const project = await projectAt({ on: server, pi, thing, phase: "ready" });

	assert.equal(setup.starts.length, 1);
	assert.equal(project.build.log, setupOutput);
});

test("given a stand-in plugin's service, the build installs its unit and the log names it with the plugin's title", async () => {
	const fake = await fakeCubicle({ connection, stdoutOf: setupUnit().stdoutOf });
	const { firstServer, pi, thing } = await buildOnPi(fake, { withStandIn: true });

	const project = await projectAt({ on: firstServer, pi, thing, phase: "ready" });

	const servicesInstall = fake.commands.find((argv) => argv.join(" ").includes("systemctl enable $units"))?.join(" ");
	assert.match(servicesInstall ?? "", /ExecStart=\/etc\/cubicle-pi\/svc\/standin-agent\.sh/);
	assert.match(servicesInstall ?? "", /exec standin-agent --serve/);
	assert.match(project.build.log, /\nService standin-agent from Stand-in\.\n/);
});

test("given a stand-in plugin's setup step and cleanup path, setup runs the step after .agents/setup and the path goes before the snapshot", async () => {
	const snapshots: FakeSnapshot[] = [];
	const setup = setupUnit();
	const removals: { argv: string[]; snapshotsBefore: number }[] = [];

	const stdoutOf = (argv: string[]) => {
		if (argv.join(" ").startsWith("sudo rm ")) {
			removals.push({ argv, snapshotsBefore: snapshots.length });
		}

		return setup.stdoutOf(argv);
	};

	const { firstServer, pi, thing } = await buildOnPi(await fakeCubicle({ connection, snapshots, stdoutOf }), {
		withStandIn: true,
	});

	const project = await projectAt({ on: firstServer, pi, thing, phase: "ready" });

	const setupScriptEnd = `./.agents/setup; fi
echo 'Setup step install-standin from Stand-in.'
sh -ec 'mkdir -p ~/.standin && hostname > ~/.standin/id'`;

	// startSetup's argv: sudo sh -ec <unit script> sh <unit> <setup script> <limit>.
	const setupScriptArg = 6;
	assert.ok(setup.starts[0]?.[setupScriptArg]?.endsWith(setupScriptEnd));
	assert.deepEqual(removals, [{ argv: ["sudo", "rm", "-rf", "--", standInCleanupPath], snapshotsBefore: 0 }]);
	assert.match(project.build.log, /\nRemoved Stand-in's cleanup paths: \/home\/cubicle\/\.standin\/id\.\n$/);
});

test("given a stand-in plugin's egress host, the project lists it under the plugin's title", async () => {
	const fake = await fakeCubicle({ connection, stdoutOf: setupUnit().stdoutOf });
	const { firstServer, pi, thing } = await buildOnPi(fake, { withStandIn: true });

	const pluginHosts = await firstServer.host.root(
		async (c) => {
			const { pluginHosts: read } = await c.get(CubicleProject.contract, { workspace: pi, thing });
			assert.ok(read);

			return read({}, c);
		},
		ctx,
		{ principal: await owner(firstServer, ctx) },
	);

	assert.deepEqual(pluginHosts, [{ title: "Stand-in", hosts: [standInEgressHost] }]);
});

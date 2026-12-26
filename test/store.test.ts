// Each case starts on a copy of the store 761511e wrote: its data reads, meta gains an install ID, projects persist.

import assert from "node:assert/strict";
import { copyFile, cp, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, until, Workspace } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { ids, owner, type TestServer, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { CubicleBox, CubiclePreview, CubicleProject } from "../src/contract.ts";
import { CubicleStore } from "../src/server/store.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

const storeFrom761511e = fileURLToPath(new URL("fixtures/store-761511e.db", import.meta.url));

// What the 761511e build saved into the fixture, written out as it saved them.
const accountSeededAt761511e = "01a2aa1f-2ed3-77fa-aafa-a80068b04f22";

const accountFrom761511e = {
	apiKeyToken: "token-from-761511e",
	org: "acme",
	sshIdentityFile: "/home/pi/.ssh/id_ed25519",
	defaultSize: "small",
	defaultBaseImage: "debian-cloud",
	gatewayHostKeys: [],
	gatewayHost: "ssh.cubicle.sh",
	revision: 3,
};

const boxThingFrom761511e = ids.thing("box-from-761511e", CubicleBox);

const boxFrom761511e = {
	boxId: "11111111-1111-4111-8111-111111111111",
	boxName: "dev",
	org: "acme",
	boxState: "paused",
	environment: "pi-checkout",
	size: "small",
	sshHost: "ssh.cubicle.sh",
	revision: 2,
};

const previewThingFrom761511e = ids.thing("preview-from-761511e", CubiclePreview);

const previewFrom761511e = { box: boxThingFrom761511e, port: 3000, path: "/docs" };

let server: TestServer;

let staged: string;

/** The plugin as a Pi loads it: its files and the Cubicle SDK, without the test's own Pi Roam. */
async function stagePlugin() {
	const dir = await mkdtemp(join(tmpdir(), "cubicle-store-plugin-"));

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

before(async () => {
	staged = await stagePlugin();
});

after(() => rm(staged, { recursive: true, force: true }));

beforeEach(async () => {
	const dataDir = await mkdtemp(join(tmpdir(), "cubicle-store-data-"));
	await mkdir(join(dataDir, "server"));
	await copyFile(storeFrom761511e, join(dataDir, "server/store.sqlite"));
	server = await testServer({ plugins: [staged], dataDir }, ctx);
});

afterEach(() => server.close(ctx));

test("given the account, Box and preview the 761511e build saved, each reads back as it was saved", async () => {
	const read = await server.host.root(async (c) => {
		const store = await c.get(CubicleStore, {});

		return {
			account: await store.accounts.get(accountSeededAt761511e, c),
			box: await store.boxes.get(boxThingFrom761511e, c),
			preview: await store.previews.get(previewThingFrom761511e, c),
		};
	}, ctx);

	assert.deepEqual(read, { account: accountFrom761511e, box: boxFrom761511e, preview: previewFrom761511e });
});

test("given meta from 761511e, the first read makes an install ID and a restart keeps it", async () => {
	const installId = await server.host.root(async (c) => (await c.get(CubicleStore, {})).installId({}, c), ctx);
	server = await server.restart(ctx);

	const meta = await server.host.root(async (c) => (await c.get(CubicleStore, {})).meta.get("default", c), ctx);

	assert.notEqual(installId, "");
	assert.deepEqual(meta, { activeAccount: accountSeededAt761511e, installId });
});

test("given a project's repo, branch and an allow-list host saved, a restart keeps them and the other settings' defaults", async () => {
	const savedRepo = "acme/checkout";
	const savedBranch = "release";
	const savedEgressHost = "api.example.com";
	const me = await owner(server, ctx);
	const pi = await server.host.root(async (c) => (await c.get(Things, {})).pi({}, c), ctx);

	const thing = await server.host.root(
		async (c) => {
			const { makeThing } = await c.get(Workspace, { workspace: pi });
			assert.ok(makeThing);
			const made = await makeThing({ kind: CubicleProject.name, name: "Checkout", input: {} }, c);
			const project = ids.thing(made.thing, CubicleProject);
			const { change } = await c.get(CubicleProject.contract, { workspace: pi, thing: project });
			assert.ok(change);
			await change({ repo: savedRepo, branch: savedBranch, egress: [savedEgressHost] }, c);

			return project;
		},
		ctx,
		{ principal: me },
	);

	server = await server.restart(ctx);

	const settings = await server.host.root(
		async (c) => {
			const { settings } = await c.get(CubicleProject.contract, { workspace: pi, thing });
			assert.ok(settings);
			await until(settings, (saved) => saved.repo !== "", within("the saved repo", c));

			return settings.value;
		},
		ctx,
		{ principal: me },
	);

	assert.deepEqual(settings, {
		repo: savedRepo,
		branch: savedBranch,
		size: "default",
		image: "debian-cloud",
		perChat: false,
		environment: "",
		variables: [],
		egress: [savedEgressHost],
		githubAppId: "",
		githubInstallation: "",
		githubKey: "",
		snapshot: "",
		build: { phase: "idle", id: "", builder: "", snapshot: "", log: "" },
	});
});

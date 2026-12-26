// Boxes other plugins make for themselves against a fake Cubicle, with the stand-in plugin: a pool Box from the project
// snapshot that no chat owns, and a fork of a Box the stand-in made, which loses the labels tying it to a chat. Copies,
// forks and New Box from this alike, lose the stand-in's cleanup path before its service restarts. And kept terminals
// are listed per Box, so a copy of a Box lists none of its source's.

import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { afterEach, test } from "node:test";
import { type Ctx, BACKGROUND_CONTEXT as ctx, type Reference, Workspace } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { ids, owner, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { CubicleBoxHooks } from "../src/contract.server.ts";
import { CubicleBox, CubicleProject } from "../src/contract.ts";
import { boxTerminals } from "../src/server/connector.ts";
import { CubicleStore, madeRecord } from "../src/server/store.ts";
import { type FakeSnapshot, fakeCubicle } from "./fake-cubicle.ts";
import {
	attachAtPi,
	stagePlugin,
	stageStandIn,
	standInCleanupPath,
	standInHeard,
	standInService,
} from "./hooked-pi.ts";

const connection = { id: "connection-1", applicationId: "pi-roam", org: { name: "acme" }, permissions: [] };

// A UUID, since the SDK reads any other reference as a Box name in the org.
const boxId = "55555555-5555-4555-8555-555555555555";

/** The stand-in's manifest name, which it calls the hooks as, and another plugin's. */
const standInPlugin = "test.standin";

const otherPlugin = "other.plugin";

/** The key the stand-in forks under, which the plugin namespaces by the caller. */
const forkKey = "fork-1";

const projectSnapshot = "snapshot-of-hello-world";

const readyBuild = { phase: "ready", id: "build-1", builder: "", snapshot: "", log: "" } as const;

/** The labels of a chat's Box, which a fork of it must not keep. */
const chatBoxLabels = {
	"pi-roam": "true",
	"pi-roam-chat": "session-1",
	"pi-roam-agent": "session-1",
	"pi-roam-owner": standInPlugin,
	"pi-roam-key": "chat-session-1-1",
	"pi-roam-project": "project-1",
};

/** What a command a copy ran did, by what it names: the stand-in's cleanup path, or its service. */
const whatRan = (argv: string[]) => {
	if (argv.includes(standInCleanupPath)) {
		return "removed the cleanup path";
	}

	return argv.includes(standInService.name) ? "restarted the service with its secret" : argv.join(" ");
};

/** What a test opened, closed after it. */
type Opened = { server?: TestServer; cubicle?: { close(): Promise<void> }; staged?: string[] };

const opened: Opened = {};

afterEach(async () => {
	await opened.server?.close(ctx);
	await opened.cubicle?.close();

	for (const dir of opened.staged ?? []) {
		await rm(dir, { recursive: true, force: true });
	}

	delete process.env.CUBICLE_API_URL;
});

/** A Pi with the stand-in, a running Box carrying a chat's labels and holding `snapshots` attached, and a project whose
 * snapshot is built. */
async function standInAtPi({ snapshots = [] }: { snapshots?: FakeSnapshot[] } = {}) {
	const running = { id: boxId, name: "dev", size: "small", state: "running", labels: chatBoxLabels };
	const fake = await fakeCubicle({ connection, boxes: [running], snapshots });
	opened.cubicle = fake;
	process.env.CUBICLE_API_URL = fake.url;
	const plugin = await stagePlugin();
	const standIn = await stageStandIn(plugin);
	opened.staged = [plugin, standIn];
	const server = await testServer({ plugins: [plugin, standIn] }, ctx);
	opened.server = server;
	const machine = await attachAtPi(server, { apiKey: fake.apiKey, boxRef: boxId });

	const asStandIn = <T>(use: (hooks: Reference<typeof CubicleBoxHooks>) => Promise<T>) =>
		server.host.root(async (c) => use(await c.get(CubicleBoxHooks, { caller: standInPlugin })), ctx);

	const asStore = <T>(use: (store: Reference<typeof CubicleStore>) => Promise<T>) =>
		server.host.root(async (c) => use(await c.get(CubicleStore, {})), ctx);

	// The made record a pool make writes for plugin `owner`.
	const madeFor = ({ owner: plugin }: { owner: string }) =>
		asStore((store) => {
			const made = {
				...madeRecord({ boxId, org: connection.org.name, project: "", thing: machine }),
				owner: plugin,
			};

			return store.setMade({ key: chatBoxLabels["pi-roam-key"], made }, ctx);
		});

	const principal = await owner(server, ctx);

	const project = await server.host.root(
		async (c) => {
			const pi = await (await c.get(Things, {})).pi({}, c);
			const { makeThing } = await c.get(Workspace, { workspace: pi });
			assert.ok(makeThing);
			const input = { kind: CubicleProject.name, name: "Hello World", input: {} };
			const thing = ids.thing((await makeThing(input, c)).thing, CubicleProject);
			await (await c.get(CubicleStore, {})).setBuild({ thing, build: readyBuild, snapshot: projectSnapshot }, c);

			return thing;
		},
		ctx,
		{ principal },
	);

	const boxPage = async (c: Ctx) =>
		c.get(CubicleBox.contract, { workspace: await (await c.get(Things, {})).pi({}, c), thing: machine });

	const onBoxPage = <T>(use: (page: Awaited<ReturnType<typeof boxPage>>, c: Ctx) => Promise<T>) =>
		server.host.root(async (c) => use(await boxPage(c), c), ctx, { principal });

	return { fake, machine, project, standIn, asStandIn, asStore, madeFor, onBoxPage };
}

test("given a built project, two pool makes under one key give one Box from its snapshot, which the stand-in may run on", async () => {
	const { fake, project, asStandIn } = await standInAtPi();
	const poolKey = "pool-1";
	const doNothing = ["true"];

	const first = await asStandIn((hooks) => hooks.makePoolBox({ project, key: poolKey }, ctx));
	const again = await asStandIn((hooks) => hooks.makePoolBox({ project, key: poolKey }, ctx));
	const ran = await asStandIn((hooks) => hooks.run({ box: first.box, argv: doNothing }, ctx));

	assert.deepEqual(
		{
			sameBox: again.box === first.box,
			made: fake.made.map(({ snapshotId, labels }) => ({ snapshotId, project: labels?.["pi-roam-project"] })),
			exitCode: ran.exitCode,
		},
		{ sameBox: true, made: [{ snapshotId: projectSnapshot, project }], exitCode: 0 },
	);
});

test("given a Box the stand-in made with a chat's labels, its fork keeps the project but drops the chat, agent and owner", async () => {
	const { fake, machine, standIn, asStandIn, asStore, madeFor } = await standInAtPi();
	await madeFor({ owner: standInPlugin });

	const forked = await asStandIn((hooks) => hooks.forkBox({ box: machine, key: forkKey }, ctx));

	const installId = await asStore((store) => store.installId({}, ctx));

	const expectedLabels = {
		"pi-roam": "true",
		"pi-roam-made": installId,
		"pi-roam-key": "fork-test.standin-fork-1",
		"pi-roam-project": "project-1",
	};

	assert.deepEqual(
		{ labels: fake.made[0]?.labels, boxId: forked.boxId, heard: await standInHeard(standIn) },
		{ labels: expectedLabels, boxId: fake.made[0]?.id, heard: [`forked ${forked.boxId}`] },
	);
});

test("given a Box another plugin made, the stand-in's fork refuses and Cubicle makes no Box", async () => {
	const { fake, machine, asStandIn, madeFor } = await standInAtPi();
	await madeFor({ owner: otherPlugin });

	await assert.rejects(
		asStandIn((hooks) => hooks.forkBox({ box: machine, key: forkKey }, ctx)),
		/test.standin didn't make box/,
	);
	assert.deepEqual(fake.made, []);
});

test("given a Box the stand-in made, its fork loses the stand-in's cleanup path before its service restarts with its secret", async () => {
	const { fake, machine, asStandIn, madeFor } = await standInAtPi();
	await madeFor({ owner: standInPlugin });

	await asStandIn((hooks) => hooks.forkBox({ box: machine, key: forkKey }, ctx));

	assert.deepEqual(fake.commands.map(whatRan), ["removed the cleanup path", "restarted the service with its secret"]);
});

test("given a memory snapshot of a Box, New Box from this loses the stand-in's cleanup path before its service restarts", async () => {
	const box = { id: boxId, name: "dev" };
	const memorySnapshot = { id: "snapshot-1", name: "before-change", includeMemory: true, box, size: "small" };
	const { fake, onBoxPage } = await standInAtPi({ snapshots: [memorySnapshot] });

	await onBoxPage(async (page, c) => page.newBoxFrom?.({ snapshot: memorySnapshot.id }, c));

	assert.deepEqual(fake.commands.map(whatRan), ["removed the cleanup path", "restarted the service with its secret"]);
});

test("given a kept terminal on a source Box, the source lists it and a copy of it, which keeps the holder, lists none", async () => {
	const sourceBoxId = "source-box";
	const copyBoxId = "copy-box";

	const keptOnSource = {
		id: "terminal-1",
		pid: 1,
		tag: null,
		cols: 80,
		rows: 24,
		startedAt: 0,
		end: 0,
		exitCode: null,
	};

	const keptByScope = new Map([[`chat-1@${sourceBoxId}`, [keptOnSource]]]);
	const unused = () => Promise.reject(new Error("the test only lists terminals"));

	// The holder a copy keeps from its source, with every terminal opened on either.
	const holder = {
		open: unused,
		attach: unused,
		close: unused,
		list: async (scope: string) => keptByScope.get(scope) ?? [],
	};

	const listed = async (boxId: string) => (await boxTerminals(holder, boxId).list("chat-1")).map(({ id }) => id);

	assert.deepEqual(
		{ onSource: await listed(sourceBoxId), onCopy: await listed(copyBoxId) },
		{ onSource: ["terminal-1"], onCopy: [] },
	);
});

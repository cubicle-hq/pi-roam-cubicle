// A chat's first request in a Box-per-chat project makes its Box from the project snapshot, through the project's part
// in the chat's worker, CubicleChats and the Box thing's making hook, against a fake Cubicle. The fake has no SSH
// gateway, so the move onto the Box fails, as it does for a Pi signed in with an org API key.

import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Ctx, BACKGROUND_CONTEXT as ctx, type Reference, until, Workspace } from "@earendil-works/pi-roam/v1";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	ids,
	owner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { CubicleAccount, CubicleBox, CubicleProject, type ProjectVariable } from "../src/contract.ts";
import { type ChatStep, CubicleChatBox, CubicleChats } from "../src/own.ts";
import { CubicleAccess } from "../src/server/access.ts";
import { ProjectBuilds } from "../src/server/project.ts";
import { CubicleStore, type StoredMade } from "../src/server/store.ts";
import { fakeCubicle } from "./fake-cubicle.ts";
import { fakeGithub } from "./fake-github.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

const connection = { id: "connection-1", applicationId: "pi-roam", org: { name: "acme" }, permissions: [] };

const projectSnapshot = "snapshot-of-hello-world";

const projectEnvironment = "hello-world";

const readyBuild = { phase: "ready", id: "build-1", builder: "", snapshot: "", log: "" } as const;

type Closable = { close(): Promise<void> };

/** What a test opened, closed after it. */
type Opened = { server?: TestServer; chat?: TestHarness; staged?: string; cubicle?: Closable; github?: Closable };

const opened: Opened = {};

afterEach(async () => {
	await opened.chat?.close(ctx);
	await opened.server?.close(ctx);
	await opened.cubicle?.close();
	await rm(opened.staged ?? "", { recursive: true, force: true });
	await opened.github?.close();
	delete process.env.GITHUB_API_URL;
	delete process.env.CUBICLE_API_URL;
	delete process.env.CUBICLE_AGENT_IDLE_SECONDS;
	delete process.env.CUBICLE_PERSON_IDLE_SECONDS;
});

/** The plugin as a Pi loads it: its files and the Cubicle SDK, without the test's own Pi Roam. */
async function stagePlugin() {
	const dir = await mkdtemp(join(tmpdir(), "cubicle-chats-plugin-"));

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

/** A GitHub App the project's git uses, when a test gives one. */
type GithubSetup = { githubApp?: { repo: string; appId: string; installationId: string; privateKey: string } };

/** A chat below Pi whose project at Pi gives each chat a Box, from a built snapshot with Environment `projectEnvironment`. */
async function chatInProject({
	environmentsAtCubicle,
	githubApp,
	stdoutOf,
	pauseMs,
	pausesRefusedAsStarting,
	variables = [],
}: { environmentsAtCubicle: string[]; variables?: ProjectVariable[] } & GithubSetup &
	Pick<Parameters<typeof fakeCubicle>[0], "stdoutOf" | "pauseMs" | "pausesRefusedAsStarting">) {
	const environments = environmentsAtCubicle;
	const fake = await fakeCubicle({ connection, environments, stdoutOf, pauseMs, pausesRefusedAsStarting });
	opened.cubicle = fake;
	process.env.CUBICLE_API_URL = fake.url;
	opened.staged = await stagePlugin();
	const server = await testServer({ plugins: [opened.staged, TEST_MODEL_PROVIDER] }, ctx);
	opened.server = server;
	const root = <T>(use: Parameters<typeof server.host.root<T>>[0]) => server.host.root(use, ctx);
	const pi = await root(async (c) => (await c.get(Things, {})).pi({}, c));
	// The API key goes into Pi's file vault, which seeds after the server starts.
	await root(async (c) => until((await c.get(OneThing, { kind: FileVaultKind.name })).thing, (v) => v !== "", c));

	const project = await server.host.root(
		async (c) => {
			const store = await c.get(CubicleStore, {});
			const account = ids.thing((await store.meta.get("default", c))?.activeAccount ?? "", CubicleAccount);
			const { configure } = await c.get(CubicleAccount.contract, { workspace: pi, thing: account });
			const { makeThing } = await c.get(Workspace, { workspace: pi });
			assert.ok(configure && makeThing);
			await configure({ apiKey: fake.apiKey }, c);
			const input = { kind: CubicleProject.name, name: "Hello World", input: {} };
			const thing = ids.thing((await makeThing(input, c)).thing, CubicleProject);
			const settings = await c.get(CubicleProject.contract, { workspace: pi, thing });
			assert.ok(settings.change && settings.setGithubKey);
			await settings.change({ perChat: true, environment: projectEnvironment, variables }, c);

			if (githubApp) {
				const { repo, appId: githubAppId, installationId: githubInstallation, privateKey } = githubApp;
				await settings.change({ repo, githubAppId, githubInstallation }, c);
				await settings.setGithubKey({ privateKey }, c);
			}

			await store.setBuild({ thing, build: readyBuild, snapshot: projectSnapshot }, c);

			return thing;
		},
		ctx,
		{ principal: await owner(server, ctx) },
	);

	const chat = await testHarness(server, { plugins: [opened.staged] }, ctx);
	opened.chat = chat;
	await chat.held(project, (held) => held.granted.has("chat"), ctx);

	const sendMessage = () => {
		chat.respond([fauxAssistantMessage([fauxText("Done.")])]);

		return chat.ask("What runs here?", ctx);
	};

	const madeRecord = (key: string) => root(async (c) => (await c.get(CubicleStore, {})).made.get(key, c));
	const principal = await owner(server, ctx);
	const asOwner = <T>(use: Parameters<typeof server.host.root<T>>[0]) => server.host.root(use, ctx, { principal });

	/** The chat's Box step, as its owner's composer shows it, once it stops making or moving. */
	const settledStep = () =>
		asOwner(async (c) => {
			const chatBox = await c.get(CubicleChatBox, { workspace: chat.session });

			return until(chatBox.step, ({ step }) => step !== "making" && step !== "moving", c);
		});

	return { fake, chat, project, root, sendMessage, madeRecord, asOwner, settledStep };
}

test("given a chat's first two requests, Cubicle holds one Box from the project snapshot under the chat's first key", async () => {
	const { fake, chat, sendMessage, madeRecord } = await chatInProject({ environmentsAtCubicle: [projectEnvironment] });
	const firstKey = `chat-${chat.session}-1`;

	await sendMessage();
	await sendMessage();

	assert.deepEqual(
		fake.made.map((box) => ({ snapshot: box.snapshotId, key: box.labels?.["pi-roam-key"] })),
		[{ snapshot: projectSnapshot, key: firstKey }],
	);
	const record = await madeRecord(firstKey);
	assert.equal(record?.boxId, fake.made[0]?.id);
	assert.notEqual(record?.thing, "");
});

test("given a project with variable GREETING, the chat's first request writes it to its Box's variables file", async () => {
	const greeting = { name: "GREETING", value: "hello world" };

	const { fake, sendMessage } = await chatInProject({
		environmentsAtCubicle: [projectEnvironment],
		variables: [greeting],
	});

	await sendMessage();

	// The variables file reaches the Box through the files API, and the command that installs it reads it as stdin.
	const stdinFiles = [...fake.files].flatMap(([path, bytes]) => (path.includes("/cubicle-pi-stdin-") ? [bytes] : []));
	assert.deepEqual(stdinFiles, ["GREETING='hello world'\n"]);
});

const tokenFromGithub = "ghs_token_for_hello_world";

/** A chat in a project whose git uses a GitHub App, with a fake GitHub minting `tokenFromGithub`. */
async function chatWithGithubApp() {
	const github = await fakeGithub({ token: tokenFromGithub });
	opened.github = github;
	process.env.GITHUB_API_URL = github.url;
	const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
	const appKey = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
	const githubApp = { repo: "octocat/Hello-World", appId: "1234567", installationId: "89012345", privateKey: appKey };

	return { github, ...(await chatInProject({ environmentsAtCubicle: [projectEnvironment], githubApp })) };
}

test("given a project with a GitHub App, the chat's first request leaves a token for the repo on its Box for git", async () => {
	const { github, fake, sendMessage } = await chatWithGithubApp();

	await sendMessage();

	assert.deepEqual(
		github.requests.map(({ body }) => body.repositories),
		[["Hello-World"]],
	);
	assert.equal(fake.files.get(`${fake.made[0]?.id}:/run/cubicle-pi/git-token`), tokenFromGithub);
});

test("given a Restart, then a Stop and Start, each between two ticks, the tick after each hands the chat's Box a new token", async () => {
	const { github, chat, root, sendMessage, madeRecord, asOwner } = await chatWithGithubApp();
	await sendMessage();
	const thing = ids.thing((await madeRecord(`chat-${chat.session}-1`))?.thing ?? "", CubicleBox);
	const boxPage = (c: Ctx) => c.get(CubicleBox.contract, { workspace: chat.session, thing });
	const tick = () => root(async (c) => (await c.get(CubicleAccess, {})).pauseIdle({}, c));

	await tick();
	await asOwner(async (c) => (await boxPage(c)).restart?.({}, c));
	await tick();
	const tokensAfterRestart = github.requests.length;
	await asOwner(async (c) => {
		const { pause, start } = await boxPage(c);
		await pause?.({ includeMemory: false }, c);
		await start?.({}, c);
	});
	await tick();

	// One token at the make, one at the first tick, then one at each tick after an action.
	const tokens = { afterRestart: tokensAfterRestart, afterStopAndStart: github.requests.length };
	assert.deepEqual(tokens, { afterRestart: 3, afterStopAndStart: 4 });
});

test("given a chat's Box still starting, Pause on its Box page refuses in the plugin's words, not Cubicle's", async () => {
	const { chat, sendMessage, madeRecord, asOwner } = await chatInProject({
		environmentsAtCubicle: [projectEnvironment],
		pausesRefusedAsStarting: 1,
	});

	await sendMessage();
	const thing = ids.thing((await madeRecord(`chat-${chat.session}-1`))?.thing ?? "", CubicleBox);

	// The page shows "This Box is still starting. Try Pause again in a few seconds."
	const pauseWhileStarting = { namespace: "cubicle.boxes", key: "pauseWhileStarting", params: [] };
	await asOwner(async (c) => {
		const { pause } = await c.get(CubicleBox.contract, { workspace: chat.session, thing });

		await assert.rejects(Promise.resolve(pause?.({}, c)), { details: { message: pauseWhileStarting } });
	});
});

test("given a snapshot whose services file gives web port 3000 and worker none, the chat's first request opens one preview, of port 3000", async () => {
	const webPort = 3000;
	const servicesFile = `services:\n  web:\n    command: npm run dev\n    port: ${webPort}\n  worker:\n    command: npm run jobs\n`;
	const stdoutOf = (argv: string[]) => (argv.join(" ").includes(".amp/services.yaml") ? servicesFile : "");
	const { fake, sendMessage } = await chatInProject({ environmentsAtCubicle: [projectEnvironment], stdoutOf });

	await sendMessage();

	assert.deepEqual(fake.previews, [{ boxId: fake.made[0]?.id, port: webPort }]);
});

test("given a make that failed on a missing Environment, the next request makes the chat's Box under its second key", async () => {
	const environmentsAtCubicle: string[] = [];
	const { fake, chat, project, sendMessage, madeRecord } = await chatInProject({ environmentsAtCubicle });

	await sendMessage();
	environmentsAtCubicle.push(projectEnvironment);
	await sendMessage();

	assert.deepEqual(
		fake.boxes.map((box) => box.labels?.["pi-roam-key"]),
		[`chat-${chat.session}-2`],
	);
	const failedAttempt = { boxId: "", org: "", project, thing: "", lastUsedAt: "", chatDeletedAt: "", keep: false };
	assert.deepEqual(await madeRecord(`chat-${chat.session}-1`), failedAttempt);
});

test("given a chat whose move onto its Box failed, both tool calls are refused, nothing runs, and the composer says why", async () => {
	const { fake, chat, project, settledStep } = await chatInProject({
		environmentsAtCubicle: [projectEnvironment],
	});

	const scriptThatWouldRun = { code: 'return "the script ran";' };
	const twoScripts = [fauxToolCall("codemode", scriptThatWouldRun), fauxToolCall("codemode", scriptThatWouldRun)];

	chat.respond([
		fauxAssistantMessage(twoScripts, { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	await chat.ask("What runs here?", ctx);

	const moveFailure =
		"environments: the folder /home/cubicle/repo can't be placed: the machine can't be reached: cubicle: box " +
		`${fake.made[0]?.id} has no SSH Gateway host`;

	const refusalOfFailedMove = {
		tool: "codemode",
		isError: true,
		text:
			`<harness>\n[error] Tool call blocked: This chat's Box isn't ready: moving failed (${moveFailure}). ` +
			"Nothing ran. The person can press Try again.\n</harness>",
	};

	assert.deepEqual(chat.results(), [refusalOfFailedMove, refusalOfFailedMove]);
	assert.deepEqual(await settledStep(), { step: "failed", project, reason: moveFailure });
	assert.equal(
		chat.sections().get("cubicle_box"),
		"<cubicle_box>\nThis chat runs on its own Cubicle Box, which is made before your first tool call. Your tools run " +
			"there, in /home/cubicle/repo, whatever the machine line says for this request.\n</cubicle_box>",
	);
});

test("given a make that failed on a missing Environment, the composer's step says why", async () => {
	const { project, sendMessage, settledStep } = await chatInProject({ environmentsAtCubicle: [] });

	await sendMessage();

	const makeFailedOnEnvironment: ChatStep = { step: "failed", project, reason: "environment not found" };
	assert.deepEqual(await settledStep(), makeFailedOnEnvironment);
});

test("given a make that failed on a missing Environment, the owner's Try again makes the chat's Box under its second key", async () => {
	const environmentsAtCubicle: string[] = [];
	const { fake, chat, project, sendMessage, asOwner, settledStep } = await chatInProject({ environmentsAtCubicle });
	await sendMessage();
	environmentsAtCubicle.push(projectEnvironment);

	// What the composer's Try again calls, around its move of the chat.
	await asOwner(async (c) => {
		const chats = await c.get(CubicleChats, { workspace: chat.session, project });
		await chats.ensure({}, c);
		await chats.moved({}, c);
	});

	assert.deepEqual(
		fake.boxes.map((box) => box.labels?.["pi-roam-key"]),
		[`chat-${chat.session}-2`],
	);
	assert.deepEqual(await settledStep(), { step: "ready", project, reason: "" });
});

test("given the chat's Box paused, a connection without a wake intent is refused, and the next message wakes it", async () => {
	const { fake, chat, root, sendMessage, madeRecord } = await chatInProject({
		environmentsAtCubicle: [projectEnvironment],
	});

	await sendMessage();
	const [chatBox] = fake.made;
	assert.ok(chatBox);
	chatBox.state = "paused";
	const machine = ids.thing((await madeRecord(`chat-${chat.session}-1`))?.thing ?? "", CubicleBox);

	// What the server's keeper and the chat's worker ask before every connection, as on reconnects and the Box page.
	const connect = root(async (c) => (await c.get(CubicleAccess, {})).prepareTarget({ machine }, c));
	await assert.rejects(connect, /is paused and nobody asked to wake it/);
	assert.deepEqual({ starts: fake.starts, state: chatBox.state }, { starts: [], state: "paused" });

	await sendMessage();

	assert.deepEqual({ starts: fake.starts, state: chatBox.state }, { starts: [chatBox.id], state: "running" });
});

test("given a person's Pause still under way at Cubicle, a reconnect waits for it and is refused, and nothing starts the Box", async () => {
	const cubiclePauseMs = 300;

	const { fake, chat, root, sendMessage, madeRecord, asOwner } = await chatInProject({
		environmentsAtCubicle: [projectEnvironment],
		pauseMs: cubiclePauseMs,
	});

	await sendMessage();
	const machine = ids.thing((await madeRecord(`chat-${chat.session}-1`))?.thing ?? "", CubicleBox);
	const boxPage = (c: Ctx) => c.get(CubicleBox.contract, { workspace: chat.session, thing: machine });

	const pause = asOwner(async (c) => (await boxPage(c)).pause?.({}, c));
	await fake.firstPauseAsked;
	// Without the lock, admit would read the Box still running and let a connect through, which wakes it once paused.
	const reconnect = root(async (c) => (await c.get(CubicleAccess, {})).prepareTarget({ machine }, c));

	await assert.rejects(reconnect, /is paused and nobody asked to wake it/);
	await pause;
	assert.deepEqual({ state: fake.made[0]?.state, starts: fake.starts }, { state: "paused", starts: [] });
});

test("given the chat's Box paused, its services read as none without waking it, and Restart and Logs wake it first", async () => {
	const webLog = "2026-12-25T10:00:00+0000 box web.sh[401]: ready on 3000\n";
	const stdoutOf = (argv: string[]) => (argv.includes("journalctl") ? webLog : "");

	const { fake, chat, sendMessage, madeRecord, asOwner } = await chatInProject({
		environmentsAtCubicle: [projectEnvironment],
		stdoutOf,
	});

	await sendMessage();
	const [chatBox] = fake.made;
	assert.ok(chatBox);
	chatBox.state = "paused";

	// SAFETY: the chat's made record names its CubicleBox thing.
	const boxPage = {
		workspace: chat.session,
		thing: ids.thing((await madeRecord(`chat-${chat.session}-1`))?.thing ?? "", CubicleBox),
	};

	const [listedWhilePaused, logs] = await asOwner(async (c) => {
		const { services, restartService, serviceLogs } = await c.get(CubicleBox.contract, boxPage);
		assert.ok(services && restartService && serviceLogs);
		const listed = await services({}, c);
		await restartService({ name: "web" }, c);

		return [listed, await serviceLogs({ name: "web" }, c)];
	});

	assert.deepEqual(
		{ listedWhilePaused, starts: fake.starts, restart: fake.commands.at(-2), logs },
		{
			listedWhilePaused: null,
			starts: [chatBox.id],
			restart: ["sudo", "systemctl", "restart", "cubicle-svc-web.service"],
			logs: webLog,
		},
	);
});

test("given windows of no time, the loop's tick pauses the chat's Box and stores paused, so the composer offers Wake", async () => {
	process.env.CUBICLE_AGENT_IDLE_SECONDS = "0";
	process.env.CUBICLE_PERSON_IDLE_SECONDS = "0";

	const { fake, chat, root, sendMessage, madeRecord } = await chatInProject({
		environmentsAtCubicle: [projectEnvironment],
	});

	await sendMessage();
	const machine = ids.thing((await madeRecord(`chat-${chat.session}-1`))?.thing ?? "", CubicleBox);

	await root(async (c) => (await c.get(CubicleAccess, {})).pauseIdle({}, c));

	const storedState = await root(async (c) => (await (await c.get(CubicleStore, {})).boxes.get(machine, c))?.boxState);
	assert.deepEqual({ atCubicle: fake.made[0]?.state, stored: storedState }, { atCubicle: "paused", stored: "paused" });
});

test("given an agent window of no time, the person's message keeps the chat's Box running through the loop's tick", async () => {
	process.env.CUBICLE_AGENT_IDLE_SECONDS = "0";
	const { fake, root, sendMessage } = await chatInProject({ environmentsAtCubicle: [projectEnvironment] });
	await sendMessage();

	await root(async (c) => (await c.get(CubicleAccess, {})).pauseIdle({}, c));

	assert.equal(fake.made[0]?.state, "running");
});

test("given windows of no time, a running tool call keeps the chat's Box running through a tick, and its end lets the next pause it", async () => {
	process.env.CUBICLE_AGENT_IDLE_SECONDS = "0";
	process.env.CUBICLE_PERSON_IDLE_SECONDS = "0";

	const { fake, chat, project, root, sendMessage, asOwner } = await chatInProject({
		environmentsAtCubicle: [projectEnvironment],
	});

	await sendMessage();
	const tick = () => root(async (c) => (await c.get(CubicleAccess, {})).pauseIdle({}, c));
	// What the chat's part calls around a tool call that runs.
	const toolCall = { call: "call-that-runs-tests" };

	const tell = (what: "toolStarted" | "toolEnded") =>
		asOwner(async (c) => (await c.get(CubicleChats, { workspace: chat.session, project }))[what](toolCall, c));

	await tell("toolStarted");
	await tick();
	const stateWhileRunning = fake.made[0]?.state;
	await tell("toolEnded");
	await tick();

	assert.deepEqual(
		{ stateWhileRunning, stateAfterItEnded: fake.made[0]?.state },
		{ stateWhileRunning: "running", stateAfterItEnded: "paused" },
	);
});

test("given the chat's Box thing deleted with the chat, its Box is paused, and its record keeps the Box and one deletion time", async () => {
	const { fake, chat, root, sendMessage, madeRecord, asOwner } = await chatInProject({
		environmentsAtCubicle: [projectEnvironment],
	});

	await sendMessage();
	const firstKey = `chat-${chat.session}-1`;
	const machine = ids.thing((await madeRecord(firstKey))?.thing ?? "", CubicleBox);

	// What deleting the chat does to each thing living in it; the things layer runs the deleted hook in the background.
	await asOwner(async (c) => {
		const { removeThing } = await c.get(Workspace, { workspace: chat.session });
		assert.ok(removeThing);
		await removeThing({ thing: machine }, c);
	});

	const recordAfterHook = await root(async (c) => {
		const watch = await (await c.get(CubicleStore, {})).made.watch(firstKey, c);
		assert.ok(watch);

		const stamped = await new Promise<StoredMade>((resolve, reject) => {
			if (watch.value.chatDeletedAt !== "") {
				resolve(watch.value);
			}

			watch.start(async (call) => {
				if (call.kind === "failed") {
					reject(call.error);
				} else if (call.value.chatDeletedAt !== "") {
					resolve(call.value);
				}
			});
		});

		await watch.stop();

		return stamped;
	});

	// Pi Roam runs a failed hook again from the start.
	await root(async (c) => (await c.get(CubicleAccess, {})).forgetBox({ machine }, c));
	const recordAfterRepeat = await madeRecord(firstKey);

	assert.deepEqual(
		{
			state: fake.made[0]?.state,
			boxId: recordAfterHook.boxId,
			sameDeletionTime: recordAfterRepeat?.chatDeletedAt === recordAfterHook.chatDeletedAt,
		},
		{ state: "paused", boxId: fake.made[0]?.id, sameDeletionTime: true },
	);
});

test("given snapshots of the chat's Box and of another Box, its page restores and deletes its own and refuses the other's", async () => {
	const { fake, chat, sendMessage, madeRecord, asOwner } = await chatInProject({
		environmentsAtCubicle: [projectEnvironment],
	});

	await sendMessage();
	const chatBox = { id: fake.made[0]?.id ?? "", name: "chat-box" };
	const beforeChange = { id: "snapshot-before-change", name: "before-change", includeMemory: true, box: chatBox };
	const afterChange = { ...beforeChange, id: "snapshot-after-change", name: "after-change" };
	const workbench = { id: "44444444-4444-4444-8444-444444444444", name: "workbench" };
	const workbenchBackup = { id: "snapshot-of-workbench", name: "backup", includeMemory: false, box: workbench };
	fake.snapshots.push(beforeChange, afterChange, workbenchBackup);
	const thing = ids.thing((await madeRecord(`chat-${chat.session}-1`))?.thing ?? "", CubicleBox);
	const boxPage = async (c: Ctx) => await c.get(CubicleBox.contract, { workspace: chat.session, thing });

	await asOwner(async (c) => (await boxPage(c)).restore?.({ snapshot: beforeChange.id }, c));
	await asOwner(async (c) => (await boxPage(c)).deleteSnapshot?.({ snapshot: afterChange.id }, c));
	const deleteOthers = asOwner(async (c) => (await boxPage(c)).deleteSnapshot?.({ snapshot: workbenchBackup.id }, c));

	await assert.rejects(deleteOthers, {
		message: "cubicle: snapshot snapshot-of-workbench wasn't taken from this Box",
	});
	assert.deepEqual(
		{ restored: fake.restores, left: fake.snapshots.map(({ id }) => id) },
		{ restored: [beforeChange.id], left: [beforeChange.id, workbenchBackup.id] },
	);
});

test("given a memory snapshot taken while the chat's Box was small, New Box from this makes a small Box from it with the project's Environment and its own machine", async () => {
	const { fake, chat, project, root, sendMessage, madeRecord, asOwner } = await chatInProject({
		environmentsAtCubicle: [projectEnvironment],
	});

	await sendMessage();
	const chatBox = { id: fake.made[0]?.id ?? "", name: "chat-box" };
	// The chat's Box is at the project's size, default, which can't boot this snapshot's memory (R2.19).
	const whileSmall = { id: "snapshot-small", name: "before-resize", includeMemory: true, box: chatBox, size: "small" };
	fake.snapshots.push(whileSmall);
	const thing = ids.thing((await madeRecord(`chat-${chat.session}-1`))?.thing ?? "", CubicleBox);
	const boxPage = async (c: Ctx) => await c.get(CubicleBox.contract, { workspace: chat.session, thing });

	await asOwner(async (c) => (await boxPage(c)).newBoxFrom?.({ snapshot: whileSmall.id }, c));
	const { snapshotId, size, environment, labels = {} } = fake.made[1] ?? {};
	const copyThing = ids.thing((await madeRecord(labels["pi-roam-key"] ?? ""))?.thing ?? "", CubicleBox);
	const machineName = await root(async (c) => (await c.get(Things, {})).nameOf({ thing: copyThing }, c));

	assert.deepEqual(
		{ snapshotId, size, environment, project: labels["pi-roam-project"], machineName },
		{
			snapshotId: whileSmall.id,
			size: "small",
			environment: projectEnvironment,
			project,
			machineName: whileSmall.name,
		},
	);
});

test("given the chat's Box deleted from its page, Cubicle and Pi Roam hold neither it nor its machine, and the next message makes one under the second key", async () => {
	const { fake, chat, project, root, sendMessage, madeRecord, asOwner } = await chatInProject({
		environmentsAtCubicle: [projectEnvironment],
	});

	await sendMessage();
	const firstKey = `chat-${chat.session}-1`;
	const machine = ids.thing((await madeRecord(firstKey))?.thing ?? "", CubicleBox);

	await asOwner(async (c) =>
		(await c.get(CubicleBox.contract, { workspace: chat.session, thing: machine })).deleteRemote?.({}, c),
	);
	const machineName = await root(async (c) => (await c.get(Things, {})).nameOf({ thing: machine }, c));
	const boxesAfterDelete = fake.boxes.length;
	await sendMessage();

	const emptiedRecord = { boxId: "", org: "", project, thing: "", lastUsedAt: "", chatDeletedAt: "", keep: false };
	assert.deepEqual(
		{ boxesAfterDelete, machineName, record: await madeRecord(firstKey) },
		{ boxesAfterDelete: 0, machineName: null, record: emptiedRecord },
	);
	assert.deepEqual(
		fake.boxes.map((box) => box.labels?.["pi-roam-key"]),
		[`chat-${chat.session}-2`],
	);
});

test("given the chat's Box reset from its page, its machine holds a new Box from the project snapshot under the second key, and the next message stays on it", async () => {
	const { fake, chat, project, root, sendMessage, madeRecord, asOwner } = await chatInProject({
		environmentsAtCubicle: [projectEnvironment],
	});

	await sendMessage();
	const [firstKey, secondKey] = [`chat-${chat.session}-1`, `chat-${chat.session}-2`];
	const machine = ids.thing((await madeRecord(firstKey))?.thing ?? "", CubicleBox);
	const boxPage = async (c: Ctx) => await c.get(CubicleBox.contract, { workspace: chat.session, thing: machine });

	await asOwner(async (c) => (await boxPage(c)).reset?.({}, c));
	await sendMessage();
	const resetBox = fake.made[1];
	const boxIdOfMachine = await root(async (c) => (await (await c.get(CubicleStore, {})).boxes.get(machine, c))?.boxId);

	const emptiedRecord = { boxId: "", org: "", project, thing: "", lastUsedAt: "", chatDeletedAt: "", keep: false };
	assert.deepEqual(
		{
			boxesAtCubicle: fake.boxes.map((box) => box.labels?.["pi-roam-key"]),
			from: resetBox?.snapshotId,
			environment: resetBox?.environment,
			boxIdOfMachine,
			firstRecord: await madeRecord(firstKey),
			secondRecordThing: (await madeRecord(secondKey))?.thing,
		},
		{
			boxesAtCubicle: [secondKey],
			from: projectSnapshot,
			environment: projectEnvironment,
			boxIdOfMachine: resetBox?.id,
			firstRecord: emptiedRecord,
			secondRecordThing: machine,
		},
	);
});

test("given a deleted project whose chat still has its Box, the cleanup refuses and keeps the Environment until that Box is deleted", async () => {
	const { fake, chat, project, root, sendMessage, madeRecord, asOwner } = await chatInProject({
		environmentsAtCubicle: [projectEnvironment],
	});

	await sendMessage();
	const machine = ids.thing((await madeRecord(`chat-${chat.session}-1`))?.thing ?? "", CubicleBox);
	const forget = () => root(async (c) => (await c.get(ProjectBuilds, {})).forget({ thing: project }, c));

	const whileBoxLeft = await forget().then(
		() => "passed",
		(error: Error) => error.message,
	);

	const environmentsWhileBoxLeft = [...fake.environments];
	await asOwner(async (c) =>
		(await c.get(CubicleBox.contract, { workspace: chat.session, thing: machine })).deleteRemote?.({}, c),
	);
	await forget();
	const settingsAfter = await root(async (c) => (await c.get(CubicleStore, {})).projects.get(project, c));

	assert.deepEqual(
		{ whileBoxLeft, environmentsWhileBoxLeft, environmentsAfter: fake.environments, settingsAfter },
		{
			whileBoxLeft: `cubicle: Environment ${projectEnvironment} waits for 1 Boxes to go`,
			environmentsWhileBoxLeft: [projectEnvironment],
			environmentsAfter: [],
			settingsAfter: undefined,
		},
	);
});

test("given the chat's paused Box last used 8 days ago, the server's first tick deletes it, and the next message makes one under the second key", async () => {
	const { fake, chat, root, sendMessage, madeRecord } = await chatInProject({
		environmentsAtCubicle: [projectEnvironment],
	});

	await sendMessage();
	const firstKey = `chat-${chat.session}-1`;
	const record = await madeRecord(firstKey);
	const [chatBox] = fake.made;
	assert.ok(record && chatBox);
	chatBox.state = "paused";
	const eightDaysMs = 8 * 24 * 60 * 60_000;
	const lastUsedAt = new Date(Date.now() - eightDaysMs).toISOString();
	await root(async (c) =>
		(await c.get(CubicleStore, {})).setMade({ key: firstKey, made: { ...record, lastUsedAt } }, c),
	);

	await root(async (c) => (await c.get(CubicleAccess, {})).pauseIdle({}, c));
	await sendMessage();

	assert.deepEqual(
		fake.boxes.map((box) => box.labels?.["pi-roam-key"]),
		[`chat-${chat.session}-2`],
	);
});

test("given the chat's Box last used on 20 December, its page reads a delete date of 27 December, and Keep clears it", async () => {
	const { chat, root, sendMessage, madeRecord, asOwner } = await chatInProject({
		environmentsAtCubicle: [projectEnvironment],
	});

	await sendMessage();
	const firstKey = `chat-${chat.session}-1`;
	const record = await madeRecord(firstKey);
	assert.ok(record);
	const lastUsedAt = "2026-12-20T10:00:00.000Z";
	await root(async (c) =>
		(await c.get(CubicleStore, {})).setMade({ key: firstKey, made: { ...record, lastUsedAt } }, c),
	);
	const boxPage = { workspace: chat.session, thing: ids.thing(record.thing, CubicleBox) };

	const [beforeKeep, afterKeep] = await asOwner(async (c) => {
		const { deletion, keep } = await c.get(CubicleBox.contract, boxPage);
		assert.ok(deletion && keep);
		const before = await deletion({}, c);
		await keep({ keep: true }, c);

		return [before, await deletion({}, c)];
	});

	const sevenDaysAfterLastUse = "2026-12-27T10:00:00.000Z";
	assert.deepEqual(
		{ beforeKeep, afterKeep, keptInRecord: (await madeRecord(firstKey))?.keep },
		{
			beforeKeep: { keep: false, deleteAfter: sevenDaysAfterLastUse },
			afterKeep: { keep: true, deleteAfter: "" },
			keptInRecord: true,
		},
	);
});

/** The chat's first record marked as its chat deleted on 21 December, last used on 20 December, and its account page. */
async function deletedChatOnAccountPage() {
	const opened = await chatInProject({ environmentsAtCubicle: [projectEnvironment] });
	const { chat, root, sendMessage, madeRecord, asOwner } = opened;
	await sendMessage();
	const firstKey = `chat-${chat.session}-1`;
	const record = await madeRecord(firstKey);
	assert.ok(record);
	const deletedChat = { lastUsedAt: "2026-12-20T10:00:00.000Z", chatDeletedAt: "2026-12-21T09:00:00.000Z" };
	await root(async (c) =>
		(await c.get(CubicleStore, {})).setMade({ key: firstKey, made: { ...record, ...deletedChat } }, c),
	);

	const onAccountPage = <T>(use: (account: AccountPage, c: Ctx) => Promise<T>) =>
		asOwner(async (c) => {
			const pi = await (await c.get(Things, {})).pi({}, c);

			const thing = ids.thing(
				(await (await c.get(CubicleStore, {})).meta.get("default", c))?.activeAccount ?? "",
				CubicleAccount,
			);

			return use(await c.get(CubicleAccount.contract, { workspace: pi, thing }), c);
		});

	return { ...opened, firstKey, onAccountPage };
}

type AccountPage = Reference<typeof CubicleAccount.contract>;

/** The deleted chats' Boxes the account page lists. */
async function deletedChatBoxes({ deletedChatBoxes: list }: AccountPage, c: Ctx) {
	assert.ok(list);

	return list({}, c);
}

test("given a deleted chat's Box, Global → Cubicle lists it with its dates, and Delete now deletes it and empties the list", async () => {
	const { fake, onAccountPage } = await deletedChatOnAccountPage();
	const [chatBox] = fake.made;
	assert.ok(chatBox);

	const listed = await onAccountPage(deletedChatBoxes);

	await onAccountPage(async ({ deleteChatBox }, c) => {
		assert.ok(deleteChatBox);
		await deleteChatBox({ id: chatBox.id }, c);
	});

	const listedAfterDelete = await onAccountPage(deletedChatBoxes);

	const sweptOn27December = "2026-12-27T10:00:00.000Z";
	assert.deepEqual(
		{ listed, listedAfterDelete, atCubicle: fake.boxes.length },
		{
			listed: [
				{
					id: chatBox.id,
					name: chatBox.name,
					chatDeletedAt: "2026-12-21T09:00:00.000Z",
					deleteAfter: sweptOn27December,
				},
			],
			listedAfterDelete: [],
			atCubicle: 0,
		},
	);
});

test("given a deleted chat's Box attached again at Pi, it leaves the list and its record names the new Box thing", async () => {
	const { fake, firstKey, madeRecord, onAccountPage } = await deletedChatOnAccountPage();
	const attach = { kind: CubicleBox.name, name: "Kept work", input: { mode: "attach", boxRef: fake.made[0]?.id } };

	const attached = await onAccountPage(async (_account, c) => {
		const pi = await (await c.get(Things, {})).pi({}, c);

		const { makeThing } = await c.get(Workspace, { workspace: pi });
		assert.ok(makeThing);

		return makeThing(attach, c);
	});

	const listed = await onAccountPage(deletedChatBoxes);

	const record = await madeRecord(firstKey);
	assert.deepEqual(
		{ listed, thing: record?.thing, chatDeletedAt: record?.chatDeletedAt },
		{ listed: [], thing: attached.thing, chatDeletedAt: "" },
	);
});

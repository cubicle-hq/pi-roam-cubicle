// The agents' service tools on a Box an agent made in a plain chat, against a fake Cubicle: what a code-mode script
// gets back from `services`, `restart-service` and `service-logs`, and what the fake ran. A Box-per-chat chat can't run
// tools here: the fake has no SSH gateway, so the chat never reaches its Box and every tool call is refused.

import assert from "node:assert/strict";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, until } from "@earendil-works/pi-roam/v1";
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
import { CubicleAccount, CubicleBox, CubiclePreview } from "../src/contract.ts";
import { CubicleAccess } from "../src/server/access.ts";
import { PreviewRegistry } from "../src/server/preview.ts";
import { CubicleStore } from "../src/server/store.ts";
import { fakeCubicle } from "./fake-cubicle.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

const connection = { id: "connection-1", applicationId: "pi-roam", org: { name: "acme" }, permissions: [] };

type Closable = { close(): Promise<void> };

/** What a test opened, closed after it. */
type Opened = { server?: TestServer; chat?: TestHarness; staged?: string; cubicle?: Closable };

const opened: Opened = {};

afterEach(async () => {
	await opened.chat?.close(ctx);
	await opened.server?.close(ctx);
	await opened.cubicle?.close();
	await rm(opened.staged ?? "", { recursive: true, force: true });
	delete process.env.CUBICLE_API_URL;
});

/** The plugin as a Pi loads it: its files and the Cubicle SDK, without the test's own Pi Roam. */
async function stagePlugin() {
	const dir = await mkdtemp(join(tmpdir(), "cubicle-tools-plugin-"));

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

/** A plain chat whose agent runs `script` in code mode against a signed-in fake Cubicle, and what the script returned. */
async function agentRuns({
	script,
	stdoutOf,
}: { script: string } & Pick<Parameters<typeof fakeCubicle>[0], "stdoutOf">) {
	const fake = await fakeCubicle({ connection, stdoutOf });

	opened.cubicle = fake;
	process.env.CUBICLE_API_URL = fake.url;
	opened.staged = await stagePlugin();
	const server = await testServer({ plugins: [opened.staged, TEST_MODEL_PROVIDER] }, ctx);
	opened.server = server;

	await server.host.root(
		async (c) => {
			const pi = await (await c.get(Things, {})).pi({}, c);
			// The API key goes into Pi's file vault, which seeds after the server starts.
			await until((await c.get(OneThing, { kind: FileVaultKind.name })).thing, (v) => v !== "", c);

			const account = ids.thing(
				(await (await c.get(CubicleStore, {})).meta.get("default", c))?.activeAccount ?? "",
				CubicleAccount,
			);

			const { configure } = await c.get(CubicleAccount.contract, { workspace: pi, thing: account });
			assert.ok(configure);
			await configure({ apiKey: fake.apiKey }, c);
		},
		ctx,
		{ principal: await owner(server, ctx) },
	);

	const chat = await testHarness(server, { plugins: [opened.staged] }, ctx);
	opened.chat = chat;
	chat.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code: script })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	await chat.ask("Check the web service.", ctx);
	const answer = chat.results()[0]?.text ?? "";

	const returned = JSON.parse(answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1));

	return { fake, server, session: chat.session, returned };
}

const makeBox = 'const { box } = await tools.cubicle__boxes__box__create({ name: "Web box" });';

test("given an agent that made three Boxes, its fourth create is refused with the limit, and it has no attach tool", async () => {
	const { fake, returned } = await agentRuns({
		script:
			"const refused = []; for (const name of ['Box 1', 'Box 2', 'Box 3', 'Box 4']) " +
			"await tools.cubicle__boxes__box__create({ name }).catch((error) => refused.push(String(error))); " +
			"return { refused, attach: 'cubicle__boxes__box__attach' in tools };",
	});

	const limitRefusal = "Error: cubicle: a chat's agents make at most 3 Boxes; ask the person to delete one";

	assert.deepEqual(
		{ returned, boxes: fake.boxes.length },
		{ returned: { refused: [limitRefusal], attach: false }, boxes: 3 },
	);
});

test("given an agent's make that attaches an existing Box, the server refuses it", async () => {
	const { server, fake } = await agentRuns({ script: "return { ready: true };" });
	const attachAsAgent = { input: { mode: "attach", boxRef: "existing-box" }, agent: "session-1" } as const;
	const machine = ids.thing("box-thing-1", CubicleBox);

	await assert.rejects(
		server.host.root(async (c) => (await c.get(CubicleAccess, {})).makeBox({ ...attachAsAgent, machine }, c), ctx),
		/agents can't attach Boxes/,
	);
	assert.deepEqual(fake.boxes, []);
});

test("given a Box running web after 2 restarts, the agent lists it, restarts it and reads its logs", async () => {
	const webLog = "2026-12-25T10:00:00+0000 box web.sh[401]: ready on 3000\n";
	// What the services read prints per service: name, restarts, restarts in the last 10 minutes, systemd's state.
	const webAfterTwoRestarts = "web 2 2 active\n";

	const stdoutOf = (argv: string[]) => {
		if (argv.includes("journalctl")) {
			return webLog;
		}

		return argv.join(" ").includes("NRestarts") ? webAfterTwoRestarts : "";
	};

	const { fake, returned } = await agentRuns({
		stdoutOf,
		script:
			`${makeBox} const { services } = await tools.cubicle__boxes__box__services({ box }); ` +
			'await tools.cubicle__boxes__box__restart_service({ box, name: "web" }); ' +
			'const { logs } = await tools.cubicle__boxes__box__service_logs({ box, name: "web" }); ' +
			"return { services, logs };",
	});

	assert.deepEqual(
		{ returned, restarts: fake.commands.filter((argv) => argv.includes("restart")) },
		{
			returned: {
				services: [{ name: "web", state: "active", restarts: 2, recentRestarts: 2, healthy: true }],
				logs: webLog,
			},
			restarts: [["sudo", "systemctl", "restart", "cubicle-svc-web.service"]],
		},
	);
});

test("given the agent's Box paused, its services answer null and Cubicle sees no start", async () => {
	const { fake, returned } = await agentRuns({
		script:
			`${makeBox} await tools.cubicle__boxes__box__pause({ box }); ` +
			"return await tools.cubicle__boxes__box__services({ box });",
	});

	assert.deepEqual({ returned, starts: fake.starts }, { returned: { services: null }, starts: [] });
});

test("given an agent's preview of port 3000, the agent gets the bare address and only the person the token link", async () => {
	const { fake, server, session, returned } = await agentRuns({
		script:
			`${makeBox} const { preview } = await tools.cubicle__boxes__preview__open({ box, port: 3000 }); ` +
			"const { url } = await tools.cubicle__boxes__preview__refresh({ preview }); return { preview, url };",
	});

	const bareAddress = `https://${fake.made[0]?.id.replaceAll("-", "")}.cubiclebox.sh`;
	// The open made the first token and the refresh the second.
	const tokenOfPort3000 = "preview-token-3000-2";

	const browserLink = await server.host.root(
		async (c) => {
			const { browserLink } = await c.get(CubiclePreview.contract, { workspace: session, thing: returned.preview });
			assert.ok(browserLink);

			return await until(browserLink, (link) => link !== "", c);
		},
		ctx,
		{ principal: await owner(server, ctx) },
	);

	assert.deepEqual(
		{ agentGot: returned.url, personGot: browserLink },
		{ agentGot: `${bareAddress}/`, personGot: `${bareAddress}/_cubicle/auth#${tokenOfPort3000}` },
	);
});

const openPreview = `${makeBox} const { preview } = await tools.cubicle__boxes__preview__open({ box, port: 3000 }); return { preview };`;

const hourMs = 60 * 60_000;

/** The token in a preview's token link. */
const tokenOf = (link: string) => new URL(link).hash.slice(1);

test("given 1-hour shares, a tick now keeps one, a tick 2 hours on or Stop sharing ends it with a new token, same URL", async () => {
	const { fake, server, session, returned } = await agentRuns({ script: openPreview });
	const sharedAt = Date.now();

	const seen = await server.host.root(
		async (c) => {
			const preview = await c.get(CubiclePreview.contract, { workspace: session, thing: returned.preview });
			const now = <T>(watched: Parameters<typeof until<T>>[0]) => until(watched, () => true, c);

			const tickAt = async ({ hoursFromNow }: { hoursFromNow: number }) => {
				const dueBy = new Date(Date.now() + hoursFromNow * hourMs).toISOString();
				await (await c.get(PreviewRegistry, {})).endShares({ dueBy }, c);
			};

			const { share, sharedUntil, browserLink, url, stopSharing } = preview;
			assert.ok(share && sharedUntil && browserLink && url && stopSharing);

			const shareOneHour = async () => {
				await share({ hours: 1 }, c);

				return until(sharedUntil, (at) => at !== "", c);
			};

			const ended = async () => ({
				sharedUntil: await until(sharedUntil, (at) => at === "", c),
				token: tokenOf(await now(browserLink)),
				url: await now(url),
			});

			const hoursShared = Math.round((Date.parse(await shareOneHour()) - sharedAt) / hourMs);
			await tickAt({ hoursFromNow: 0 });
			const sharedAfterTickNow = (await now(sharedUntil)) !== "";
			await tickAt({ hoursFromNow: 2 });
			const afterLaterTick = await ended();
			await shareOneHour();
			await stopSharing({}, c);

			return { hoursShared, sharedAfterTickNow, afterLaterTick, afterStop: await ended() };
		},
		ctx,
		{ principal: await owner(server, ctx) },
	);

	const bareAddress = `https://${fake.made[0]?.id.replaceAll("-", "")}.cubiclebox.sh/`;

	// The agent's open made token 1; each end of a share opens the port again for the next one.
	assert.deepEqual(seen, {
		hoursShared: 1,
		sharedAfterTickNow: true,
		afterLaterTick: { sharedUntil: "", token: "preview-token-3000-2", url: bareAddress },
		afterStop: { sharedUntil: "", token: "preview-token-3000-3", url: bareAddress },
	});
});

test("given a shared preview, deleting it opens its port again so the shared token stops working", async () => {
	const { fake, server, session, returned } = await agentRuns({ script: openPreview });

	await server.host.root(
		async (c) => {
			const { share, sharedUntil } = await c.get(CubiclePreview.contract, {
				workspace: session,
				thing: returned.preview,
			});

			assert.ok(share && sharedUntil);
			await share({ hours: 1 }, c);
			await until(sharedUntil, (at) => at !== "", c);
		},
		ctx,
		{ principal: await owner(server, ctx) },
	);
	await server.host.root(async (c) => (await c.get(Things, {})).remove({ thing: returned.preview }, c), ctx);
	const agentsOpen = { port: 3000 };
	const rotationOnDelete = { port: 3000 };
	const opensAfterDelete = [agentsOpen, rotationOnDelete];
	// The deleted hook runs after the removal returns; wait for its rotation.
	await fake.previewsOpened(opensAfterDelete.length);

	assert.deepEqual(
		fake.previews.map(({ port }) => ({ port })),
		opensAfterDelete,
	);
});

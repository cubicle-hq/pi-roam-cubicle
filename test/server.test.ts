// Integration test for `cubicle.boxes` loaded into a real Pi Roam `testServer`
// against a local fake Cubicle HTTP API server.

import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, until, Workspace } from "@earendil-works/pi-roam/v1";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { Connection, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { ids, owner, type TestServer, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import {
	CubicleAccount,
	type CubicleAccountId,
	CubicleBox,
	type CubicleBoxId,
	CubiclePreview,
	type CubiclePreviewId,
} from "../src/contract.ts";
import { CubicleAccess } from "../src/server/access.ts";
import { apiEndpoint, PROD_API_URL } from "../src/server/client.ts";
import { CubicleStore } from "../src/server/store.ts";
import { relayed } from "../src/shared/relayed.ts";

const gatewayKey = `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${"A".repeat(43)}`;
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const BOX_ID = "11111111-2222-3333-4444-555555555555";

/** A relay ticket's grace in the staged server, short so a test sees the revoke. */
const relayGraceMs = 200;

/** Starts a minimal local HTTP server implementing the Cubicle v1 endpoints used by `@cubicle-hq/sdk`. */
async function startFakeCubicleApi() {
	const keys = new Map<string, { id: string; publicKey: string; fingerprint: string }>();
	const gateway = { host: "ssh.cubicle.sh", publicKey: gatewayKey };
	const connection = {
		id: "app1",
		applicationId: "pi-roam",
		org: { name: "acme" },
		permissions: ["boxes:read", "boxes:write", "boxes:connect", "boxes:delete"],
	};
	const logouts: string[] = [];
	let environment: string | null = null;
	const proxy = { mode: "reference", hosts: ["api.example.com"], auth: "bearer", extra: "do-not-forward" };
	const environments = [
		{
			name: "agent",
			variables: [
				{ name: "TOKEN", secret: true, proxy },
				{ name: "COLOR", secret: false, value: "do-not-forward" },
			],
		},
		{
			name: "mixed",
			variables: [
				{ name: "TOKEN", secret: true, proxy },
				{ name: "DIRECT", secret: true },
			],
		},
	];
	const writes: unknown[] = [];
	let grants = 0;
	let boxState = "running";
	let boxName = "dev-box";
	let deleted = false;
	let labels: Record<string, string> = { team: "dev" };
	const previews = new Map<number, { port: number; url: string; browserUrl: string; token: string }>();

	const boxPayload = () => ({
		id: BOX_ID,
		name: boxName,
		createdBy: { id: "u1", identity: "acme/api" },
		org: { id: "o1", name: "acme" },
		size: "small",
		baseImage: "debian-cloud",
		environment,
		labels,
		state: boxState,
		memorySaved: boxState === "paused",
		failure: null,
		pauseAt: null,
		pauseOnIdleSeconds: null,
		lastActivityAt: null,
		sourceSnapshotId: null,
		forkedFrom: null,
		expiresAt: null,
		ssh: {
			user: "cubicle",
			host: "ssh.cubicle.sh",
			command: `ssh ${BOX_ID}@ssh.cubicle.sh`,
			hostname: `${boxName}.acme.cubicle.sh`,
			hostKey: null,
		},
		createdAt: "2026-12-21T00:00:00Z",
	});

	const server: Server = createServer(async (req, res) => {
		const url = new URL(req.url ?? "/", "http://127.0.0.1");
		const method = req.method ?? "GET";
		const chunks: Buffer[] = [];
		for await (const chunk of req) chunks.push(chunk as Buffer);
		const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};

		const json = (status: number, data: unknown) => {
			res.writeHead(status, { "content-type": "application/json" });
			res.end(JSON.stringify(data));
		};

		if (url.pathname === "/v1/auth/device") {
			if (body.clientId === "pi-roam-secrets") {
				assert.deepEqual(body.scope, ["environments:write"]);
				return json(200, {
					deviceCode: "writer",
					userCode: "5678",
					verificationUriComplete: "https://example.org/approve",
					expiresIn: 60,
					interval: 1,
				});
			}
			assert.equal(body.clientId, "pi-roam");
			assert.deepEqual(body.scope, connection.permissions);
			return json(200, {
				deviceCode: "private",
				userCode: "1234",
				verificationUriComplete: "https://example.org/approve",
				expiresIn: 60,
				interval: 1,
			});
		}
		if (url.pathname === "/v1/auth/device/token") {
			if (body.deviceCode === "writer")
				return json(200, {
					token: "cbk_managedwriter",
					tokenType: "api_key",
					expiresAt: new Date(Date.now() + 60000).toISOString(),
					connection: { ...connection, applicationId: "pi-roam-secrets" },
				});
			assert.equal(body.deviceCode, "private");
			return json(200, {
				token: `cbk_managed${++grants}`,
				tokenType: "api_key",
				expiresAt: new Date(Date.now() + 60000).toISOString(),
				connection,
			});
		}
		const auth = req.headers.authorization;
		const managed = auth?.startsWith("Bearer cbk_managed");
		if (managed && auth && !logouts.includes(auth)) {
			if (url.pathname === "/v1/auth/logout") {
				logouts.push(auth);
				return json(204, {});
			}
			if (url.pathname === "/v1/ssh-keys") {
				if (method === "GET") return json(200, { items: [...keys.values()], next: null });
				const id = body.publicKey.split(" ")[2];
				const key = { id, publicKey: body.publicKey.split(" ").slice(0, 2).join(" "), fingerprint: `SHA256:${id}` };
				keys.set(id, key);
				return json(201, key);
			}
			if (method === "DELETE" && url.pathname.startsWith("/v1/ssh-keys/")) {
				return keys.delete(url.pathname.split("/").at(-1)!)
					? json(204, {})
					: json(404, { error: { code: "not_found", message: "Gone" } });
			}
		} else if (auth !== "Bearer cb_live_test_key") {
			return json(401, { error: { code: "unauthenticated", message: "Invalid API key" } });
		}

		if (method === "GET" && url.pathname === "/v1/me") {
			return json(200, {
				...(managed ? { apiKey: { connection }, sshGateway: gateway } : {}),
				id: "key-1",
				identity: "acme/api",
				scope: "write",
				orgs: [{ id: "o1", name: "acme" }],
			});
		}

		if ((method === "POST" || method === "PATCH") && url.pathname.startsWith("/v1/orgs/acme/environments")) {
			assert.equal(auth, "Bearer cbk_managedwriter");
			writes.push(body);
			return json(200, {
				name: "pi-test",
				variables: body.variables.TOKEN ? [{ name: "TOKEN", secret: true, proxy }] : [],
			});
		}
		if (method === "GET" && url.pathname === "/v1/orgs/acme/environments")
			return json(200, { items: environments, next: null });
		const matched = environments.find((env) => url.pathname === `/v1/orgs/acme/environments/${env.name}`);
		if (method === "GET" && matched) return json(200, matched);
		if (method === "GET" && url.pathname === "/v1/boxes") {
			const matches = url.searchParams.getAll("label").every((filter) => {
				const [key, value] = filter.split(":");
				return key !== undefined && labels[key] === value;
			});
			return json(200, { items: deleted || !matches ? [] : [boxPayload()], next: null });
		}

		if (method === "POST" && url.pathname === "/v1/boxes") {
			writes.push(body);
			environment = body.environment ?? null;
			labels = body.labels ?? {};
			boxName = body.name ?? "dev-box";
			boxState = "running";
			deleted = false;
			return json(201, boxPayload());
		}

		if (method === "PATCH" && url.pathname === `/v1/boxes/${BOX_ID}`) {
			writes.push(body);
			if ("environment" in body) environment = body.environment;
			if ("name" in body) boxName = body.name;
			Object.assign(labels, body.labels);
			return json(200, boxPayload());
		}
		if (method === "GET" && url.pathname === `/v1/boxes/${BOX_ID}`) {
			if (deleted) return json(404, { error: { code: "not_found", message: "Box deleted" } });
			return json(200, boxPayload());
		}

		if (method === "POST" && url.pathname === `/v1/boxes/${BOX_ID}/pause`) {
			boxState = "paused";
			return json(200, boxPayload());
		}

		if (method === "POST" && url.pathname === `/v1/boxes/${BOX_ID}/start`) {
			boxState = "running";
			return json(200, boxPayload());
		}

		if (method === "POST" && url.pathname === `/v1/boxes/${BOX_ID}/snapshots`) {
			return json(201, {
				id: "snap-1",
				name: body.name ?? "snap",
				boxId: BOX_ID,
				state: "complete",
				size: "small",
				memorySaved: true,
				createdAt: "2026-12-21T00:00:00Z",
			});
		}

		if (method === "DELETE" && url.pathname === `/v1/boxes/${BOX_ID}`) {
			deleted = true;
			boxState = "deleting";
			res.writeHead(204);
			res.end();
			return;
		}

		if (method === "GET" && url.pathname === `/v1/boxes/${BOX_ID}/previews`) {
			return json(200, { previews: [...previews.values()] });
		}

		if (method === "POST" && url.pathname === `/v1/boxes/${BOX_ID}/previews`) {
			const port = Number(body.port);
			const p = {
				port,
				url: `https://p${port}.preview.cubicle.sh`,
				token: `tok-${port}`,
				browserUrl: `https://p${port}.preview.cubicle.sh/_cubicle/auth#tok-${port}`,
			};
			previews.set(port, p);
			return json(201, p);
		}

		const delPreview = /^\/v1\/boxes\/[^/]+\/previews\/(\d+)$/.exec(url.pathname);
		if (method === "DELETE" && delPreview !== null) {
			previews.delete(Number(delPreview[1]));
			res.writeHead(204);
			res.end();
			return;
		}

		json(404, { error: { code: "not_found", message: `Unhandled ${method} ${url.pathname}` } });
	});

	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	return {
		keys,
		writes,
		connection,
		gateway,
		logouts,
		apiUrl: `http://127.0.0.1:${port}`,
		get labels() {
			return labels;
		},
		get deleted() {
			return deleted;
		},
		close: () => {
			server.closeAllConnections();
			return new Promise<void>((resolve) => server.close(() => resolve()));
		},
	};
}

async function stageProvider(dir: string) {
	const provider = `${dir}-provider`;
	await mkdir(join(provider, "src"), { recursive: true });
	await writeFile(
		join(provider, "plugin.json"),
		JSON.stringify({
			name: "test.keys",
			version: "1.0.0",
			title: "Test keys",
			description: "Offers a dummy key",
			icon: "cloud",
			requires: ["cubicle.boxes"],
		}),
	);
	await writeFile(
		join(provider, "src/plugin.ts"),
		'import {plugin} from "@earendil-works/pi-roam/v1";export const keys=plugin("test.keys");',
	);
	await writeFile(
		join(provider, "package.json"),
		JSON.stringify({ name: "test-keys", type: "module", dependencies: { "@cubicle-hq/pi-roam-cubicle": "1.0.1" } }),
	);
	const dep = join(provider, "node_modules/@cubicle-hq/pi-roam-cubicle");
	await mkdir(join(dep, "src"), { recursive: true });
	for (const file of ["contract.ts", "plugin.ts", "messages.ts"])
		await cp(join(dir, "src", file), join(dep, "src", file));
	await cp(join(dir, "package.json"), join(dep, "package.json"));
	await writeFile(
		join(provider, "src/server.ts"),
		`
 import {defineFacet} from "@earendil-works/pi-roam/v1";
 import {ProxySources} from "@cubicle-hq/pi-roam-cubicle/contract";
 export default defineFacet((_host,self)=>{
 self.contribute(ProxySources,[{
 rule:{name:"TOKEN",mode:"reference",auth:"bearer",hosts:["api.example.com"],paths:[],methods:[]},
 async provide(target){
 if(target.org!=="acme"||target.project!=="pi-test")throw new Error("Unapproved destination");
 return new TextEncoder().encode("offered-key");
 }
 }]);
 });
 `,
	);
	return provider;
}

async function stagePluginDir(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "cubicle-plugin-test-"));
	for (const entry of await readdir(ROOT)) {
		if (entry === "node_modules" || entry.startsWith(".") || entry === "test" || entry.endsWith(".tgz")) continue;
		await cp(join(ROOT, entry), join(dir, entry), { recursive: true });
	}
	// Expose runtime dependency `@cubicle-hq/sdk` without `@earendil-works/pi-roam` (which the server provides).
	await mkdir(join(dir, "node_modules"), { recursive: true });
	await cp(join(ROOT, "node_modules", "@cubicle-hq"), join(dir, "node_modules", "@cubicle-hq"), { recursive: true });
	await cp(join(ROOT, "node_modules", "yaml"), join(dir, "node_modules", "yaml"), { recursive: true });
	await rename(join(dir, "src/server.ts"), join(dir, "src/fixture.ts"));
	await writeFile(
		join(dir, "src/server.ts"),
		`import {spawn} from "node:child_process";
import {piEnvDaemons} from "@earendil-works/pi-roam/v1/server";
import {cubicleServer} from "./fixture.ts";
const connect=async(_target,token)=>spawn(piEnvDaemons().local,["serve","--token",token],{stdio:["pipe","pipe","ignore"]});
export default cubicleServer({scanHostKey:async target=>({lines:[target.hostKeyAlias+" ${gatewayKey}"],fingerprints:[]}),connect,relayGraceMs:${relayGraceMs}});`,
	);
	return dir;
}

it("keeps the desktop Controller override per Pi and honors explicit server configuration", async () => {
	const dir = await mkdtemp(join(tmpdir(), "cubicle-controller-"));
	const previous = process.env.CUBICLE_API_URL;
	try {
		delete process.env.CUBICLE_API_URL;
		assert.equal(apiEndpoint(dir), PROD_API_URL);
		const path = join(dir, "api-url");
		await writeFile(path, "https://staging.example.org/\n");
		assert.equal(apiEndpoint(dir), "https://staging.example.org");
		assert.equal(apiEndpoint(), PROD_API_URL);
		for (const invalid of [
			"http://staging.example.org",
			"https://user:pass@example.org",
			"https://example.org/?token=test",
		]) {
			await writeFile(path, invalid);
			assert.throws(() => apiEndpoint(dir));
		}
		process.env.CUBICLE_API_URL = "https://override.example.org";
		assert.equal(apiEndpoint(dir), process.env.CUBICLE_API_URL);
	} finally {
		if (previous === undefined) delete process.env.CUBICLE_API_URL;
		else process.env.CUBICLE_API_URL = previous;
		await rm(dir, { recursive: true, force: true });
	}
});

describe("cubicle.boxes integration", () => {
	let api: Awaited<ReturnType<typeof startFakeCubicleApi>>;
	let server: TestServer;
	let stagedDir: string;
	let previousApiUrl: string | undefined;

	beforeEach(async () => {
		api = await startFakeCubicleApi();
		previousApiUrl = process.env.CUBICLE_API_URL;
		process.env.CUBICLE_API_URL = api.apiUrl;
		stagedDir = await stagePluginDir();
		server = await testServer({ plugins: [stagedDir, await stageProvider(stagedDir)] }, ctx);
	});

	afterEach(async () => {
		await server?.close(ctx);
		await api?.close();
		if (previousApiUrl === undefined) {
			delete process.env.CUBICLE_API_URL;
		} else {
			process.env.CUBICLE_API_URL = previousApiUrl;
		}
		if (stagedDir)
			for (const dir of [stagedDir, `${stagedDir}-provider`]) await rm(dir, { recursive: true, force: true });
	});

	async function configureAccount() {
		const me = await owner(server, ctx);
		const pi = await server.host.root(async (c) => (await c.get(Things, {})).pi({}, c), ctx);
		// Wait for the built-in secrets file vault to finish seeding.
		await server.host.root(async (c) => {
			const vault = await c.get(OneThing, { kind: FileVaultKind.name });
			await until(vault.thing, (thing) => thing !== "", within("the file vault", c));
		}, ctx);

		// Read the seeded CubicleAccount id recorded in CubicleStore.
		const accountId = await server.host.root(async (c) => {
			const store = await c.get(CubicleStore, {});
			const meta = await store.meta.get("default", c);
			assert.ok(meta && meta.activeAccount !== "", "seeded account recorded");
			return meta.activeAccount as CubicleAccountId;
		}, ctx);

		await server.host.root(
			async (c) => {
				const account = await c.get(CubicleAccount.contract, { workspace: pi, thing: accountId });
				await until(account.configured!, (v) => v === false, within("unconfigured", c));
				await until(account.controllerUrl!, (v) => v === api.apiUrl, within("controller", c));
				const res = await account.configure!(
					{
						apiKey: "cb_live_test_key",
						sshIdentityFile: "/tmp/id_ed25519",
						defaultSize: "small",
					},
					c,
				);
				assert.equal(res.org, "acme");
				await until(account.configured!, (v) => v === true, within("configured", c));
				await until(account.org!, (v) => v === "acme", within("org", c));
			},
			ctx,
			{ principal: me },
		);
		return { me, pi, accountId };
	}

	it("pins the controller gateway, rotates an isolated identity, and blocks cached targets on disconnect", async () => {
		const { me, pi, accountId } = await configureAccount();
		const machine = await server.host.root(
			async (c) => {
				const account = await c.get(CubicleAccount.contract, { workspace: pi, thing: accountId });
				await account.disconnect!({}, c);
				const approve = async () => {
					assert.ok(account.beginConnect);
					const result = await account.beginConnect({}, c);
					assert.equal("deviceCode" in result, false);
					await new Promise((resolve) => setTimeout(resolve, result.interval + 50));
					return account.pollConnect!({ userCode: result.userCode }, c);
				};
				api.gateway.publicKey = `${gatewayKey.slice(0, -1)}B`;
				await assert.rejects(approve);
				assert.equal(api.keys.size, 0);
				assert.equal(api.logouts.length, 1);
				api.gateway.publicKey = gatewayKey;
				assert.equal(await approve(), true);
				await account.checkConnection!({}, c);
				const beforeRenewal = [...api.keys.keys()][0]!;
				assert.equal(await approve(), true);
				assert.equal(api.keys.has(beforeRenewal), false);
				assert.equal(api.keys.size, 1);
				assert.deepEqual(api.logouts, ["Bearer cbk_managed1", "Bearer cbk_managed2"]);
				const ws = await c.get(Workspace, { workspace: pi });
				return (
					await ws.makeThing!(
						{ kind: CubicleBox.name, name: "Managed", input: { mode: "attach", boxRef: BOX_ID } },
						c,
					)
				).thing as CubicleBoxId;
			},
			ctx,
			{ principal: me },
		);
		const target = () =>
			server.host.root(async (c) => (await c.get(CubicleAccess, {})).prepareTarget({ machine }, c), ctx);
		const first = await target();
		assert.equal(first.configFile, "none");
		assert.equal(first.identityAgent, "none");
		assert.equal((await stat(first.identityFile!)).mode & 0o777, 0o600);
		assert.equal(api.keys.size, 1);
		const key = [...api.keys.keys()][0]!;
		await server.host.root(
			async (c) => {
				const account = await c.get(CubicleAccount.contract, { workspace: pi, thing: accountId });
				await account.rotateKey!({}, c);
			},
			ctx,
			{ principal: me },
		);
		assert.equal(api.keys.has(key), false);
		assert.equal(api.keys.size, 1);
		await assert.rejects(stat(first.identityFile!), { code: "ENOENT" });
		const second = await target();
		assert.notEqual(first.identityFile, second.identityFile);
		await server.host.root(
			async (c) => {
				const account = await c.get(CubicleAccount.contract, { workspace: pi, thing: accountId });
				await account.disconnect!({}, c);
			},
			ctx,
			{ principal: me },
		);
		await assert.rejects(stat(second.identityFile!), { code: "ENOENT" });
		assert.equal(api.keys.size, 0);
		assert.equal(api.logouts.length, 3);
		await assert.rejects(target);
	});
	it("removes local access and warns about remote cleanup after token revocation", async () => {
		const { me, pi, accountId } = await configureAccount();
		await server.host.root(
			async (c) => {
				const account = await c.get(CubicleAccount.contract, { workspace: pi, thing: accountId });
				await account.disconnect!({}, c);
				assert.ok(account.beginConnect);
				const approval = await account.beginConnect({}, c);
				await new Promise((resolve) => setTimeout(resolve, approval.interval + 50));
				assert.equal(await account.pollConnect!({ userCode: approval.userCode }, c), true);
				const key = [...api.keys.values()][0]!;
				api.logouts.push("Bearer cbk_managed1");
				await assert.rejects(account.checkConnection!({}, c));
				await account.disconnect!({}, c);
				await until(account.configured!, (value) => !value, within("disconnected", c));
				await until(
					account.problem!,
					(value) => value?.details === key.fingerprint,
					within("remote cleanup notice", c),
				);
				assert.equal(api.keys.size, 1);
			},
			ctx,
			{ principal: me },
		);
	});
	it("given a grant without deletion, the account asks to reconnect and its Boxes stay reachable", async () => {
		const { me, pi, accountId } = await configureAccount();
		const grantAt761511e = ["boxes:read", "boxes:write", "boxes:connect"];
		const pollMargin = 50;

		const machine = await server.host.root(
			async (c) => {
				const account = await c.get(CubicleAccount.contract, { workspace: pi, thing: accountId });

				const {
					disconnect,
					beginConnect,
					pollConnect,
					checkConnection,
					listRemoteBoxes,
					problem: problems,
				} = account;

				assert.ok(disconnect && beginConnect && pollConnect && checkConnection && listRemoteBoxes && problems);
				await disconnect({}, c);
				const approval = await beginConnect({}, c);
				await new Promise((resolve) => {
					setTimeout(resolve, approval.interval + pollMargin);
				});
				assert.equal(await pollConnect({ userCode: approval.userCode }, c), true);
				api.connection.permissions = grantAt761511e;

				assert.equal(await checkConnection({}, c), null);
				await listRemoteBoxes({}, c);
				const problem = await until(problems, (value) => value !== null, within("reconnect problem", c));
				assert.equal(problem?.message.key, "reconnectForPermissions");
				assert.equal(problem?.details, "boxes:delete");

				const { makeThing } = await c.get(Workspace, { workspace: pi });
				const input = { mode: "attach", boxRef: BOX_ID } as const;
				assert.ok(makeThing);
				const made = await makeThing({ kind: CubicleBox.name, name: "Old grant", input }, c);

				return ids.thing(made.thing, CubicleBox);
			},
			ctx,
			{ principal: me },
		);

		const target = await server.host.root(
			async (c) => (await c.get(CubicleAccess, {})).prepareTarget({ machine }, c),
			ctx,
		);

		assert.equal(target.user, BOX_ID);
	});

	/** The relay ticket the keeper takes for Box BOX_ID, attached to a configured account, and a drop of it. */
	async function keeperTicket() {
		const { me, pi } = await configureAccount();

		const machine = await server.host.root(
			async (c) => {
				const { makeThing } = await c.get(Workspace, { workspace: pi });
				const input = { mode: "attach", boxRef: BOX_ID } as const;

				assert.ok(makeThing);

				return ids.thing((await makeThing({ kind: CubicleBox.name, name: "Relayed", input }, c)).thing, CubicleBox);
			},
			ctx,
			{ principal: me },
		);

		const { socket, ticket } = await server.host.root(async (c) => {
			const access = await c.get(CubicleAccess, {});
			const target = await access.prepareTarget({ machine }, c);

			return access.relayTicket({ holder: "server", machine, target }, c);
		}, ctx);

		const drop = () => server.host.root(async (c) => (await c.get(CubicleAccess, {})).dropTicket({ ticket }, c), ctx);

		return { socket, ticket, drop };
	}

	it("given an attached running Box, the keeper's relay ticket reaches pi-env on it", async () => {
		const { socket, ticket } = await keeperTicket();
		const keeperConnection = new Connection({ transport: relayed(socket, ticket) });
		const piEnvProtocol = 1;

		try {
			assert.equal((await keeperConnection.info()).protocol, piEnvProtocol);
		} finally {
			await keeperConnection.close();
		}
	});
	it("given the keeper's only ticket reference dropped, the relay closes its channel after the grace and refuses it", async () => {
		const { socket, ticket, drop } = await keeperTicket();
		const transport = relayed(socket, ticket);
		const channelEnded = Promise.withResolvers<void>();

		const keeperConnection = new Connection({
			transport: (token, events, signal) =>
				transport(
					token,
					{
						...events,
						end: (reason) => {
							channelEnded.resolve();
							events.end(reason);
						},
					},
					signal,
				),
		});

		try {
			await keeperConnection.info();
			await drop();
			await channelEnded.promise;
			await assert.rejects(keeperConnection.info(), /this relay ticket was revoked/);
		} finally {
			await keeperConnection.close();
		}
	});
	it("requests Environment access only when selected and blocks direct secrets on managed creation", async () => {
		const { me, pi, accountId } = await configureAccount();
		await server.host.root(
			async (c) => {
				const account = await c.get(CubicleAccount.contract, { workspace: pi, thing: accountId });
				await account.disconnect!({}, c);
				api.connection.permissions.push("environments:read", "environments:use");
				assert.ok(account.beginConnect);
				const result = await account.beginConnect({ allowEnvironments: true }, c);
				await new Promise((resolve) => setTimeout(resolve, result.interval + 50));
				assert.equal(await account.pollConnect!({ userCode: result.userCode }, c), true);
				const ws = await c.get(Workspace, { workspace: pi });
				await assert.rejects(
					ws.makeThing!(
						{ kind: CubicleBox.name, name: "Unsafe", input: { mode: "create", environment: "mixed" } },
						c,
					),
				);
				assert.equal(api.writes.length, 0);
				const request = {
					org: "acme",
					endpoint: api.apiUrl,
					project: "pi-test",
					create: true,
					changes: [
						{
							rule: {
								name: "TOKEN",
								auth: "bearer",
								hosts: ["api.example.com"],
								methods: [],
								paths: [],
								mode: "reference",
							},
							input: { value: "sample-key" },
						},
					],
				} satisfies import("../src/contract.ts").ProjectEdit;
				await assert.rejects(account.publish!(request, c));
				const writer = await account.authorizeSecrets!({}, c);
				await new Promise((resolve) => setTimeout(resolve, writer.interval + 50));
				assert.equal(await account.pollConnect!({ userCode: writer.userCode }, c), true);
				await assert.rejects(account.publish!({ ...request, org: "other" }, c));
				const offered = await account.sources!({}, c);
				assert.deepEqual(offered, [{ id: `${basename(stagedDir)}-provider/TOKEN`, rule: request.changes[0].rule }]);
				const published = await account.publish!(request, c);
				assert.doesNotMatch(JSON.stringify(published), /sample-key/);
				assert.deepEqual(api.writes[0], {
					name: "pi-test",
					variables: {
						TOKEN: {
							value: "sample-key",
							secret: true,
							proxy: { mode: "reference", auth: "bearer", hosts: ["api.example.com"] },
						},
					},
				});
				const rotated = await account.publish!(
					{ ...request, create: false, changes: [{ rule: offered[0]!.rule, input: { source: offered[0]!.id } }] },
					c,
				);
				assert.doesNotMatch(JSON.stringify(rotated), /offered-key/);
				assert.match(JSON.stringify(api.writes[1]), /offered-key/);
				await account.publish!(
					{ ...request, create: false, changes: [{ rule: request.changes[0].rule, input: null }] },
					c,
				);
				assert.deepEqual(api.writes[2], { variables: { TOKEN: null } });
				await account.revokeSecrets!({}, c);
				await assert.rejects(account.publish!(request, c));
				assert.ok(api.logouts.includes("Bearer cbk_managedwriter"));
			},
			ctx,
			{ principal: me },
		);
	});
	it("lists policy metadata, validates attachments and sends only the Environment name", async () => {
		const { me, pi, accountId } = await configureAccount();
		await server.host.root(
			async (c) => {
				const account = await c.get(CubicleAccount.contract, { workspace: pi, thing: accountId });
				const items = await account.listEnvironments!({}, c);
				assert.doesNotMatch(JSON.stringify(items), /do-not-forward/);
				assert.equal(items[0]?.plainVariables, 1);
				assert.deepEqual(items[0]?.rules, [
					{ name: "TOKEN", hosts: ["api.example.com"], mode: "reference", auth: "bearer", methods: [], paths: [] },
				]);
				assert.equal(items[1]?.directSecrets, 1);
				const ws = await c.get(Workspace, { workspace: pi });
				const { thing } = await ws.makeThing!(
					{
						kind: CubicleBox.name,
						name: "Agent",
						input: { mode: "create", environment: "agent", proxyOnly: true },
					},
					c,
				);
				const box = await c.get(CubicleBox.contract, { workspace: pi, thing: thing as CubicleBoxId });
				await until(box.environment!, (v) => v === "agent", within("attached", c));
				assert.equal((await account.listRemoteBoxes!({}, c))[0]?.environment, "agent");
				assert.equal((api.writes[0] as { environment: string }).environment, "agent");
				assert.doesNotMatch(JSON.stringify(api.writes), /proxy|TOKEN|do-not-forward/);
				await assert.rejects(box.setEnvironment!({ environment: "mixed" }, c));
				await assert.rejects(box.setEnvironment!({ environment: "missing" }, c));
				await box.setEnvironment!({ environment: null }, c);
				await until(box.environment!, (v) => v === "", within("detached", c));
				await box.setEnvironment!({ environment: "agent" }, c);
				assert.deepEqual(api.writes.slice(1), [{ environment: null }, { environment: "agent" }]);
			},
			ctx,
			{ principal: me },
		);
	});
	it("lists only labeled Boxes after attachment", async () => {
		const { me, pi, accountId } = await configureAccount();
		await server.host.root(
			async (c) => {
				const account = await c.get(CubicleAccount.contract, { workspace: pi, thing: accountId });
				assert.deepEqual(await account.listRemoteBoxes!({}, c), []);
				const target = { id: BOX_ID, name: "dev-box", org: "acme" };
				await assert.rejects(account.changeRemoteBox!({ ...target, change: { kind: "pause" } }, c));
				const ws = await c.get(Workspace, { workspace: pi });
				const { thing } = await ws.makeThing!(
					{ kind: CubicleBox.name, name: "Attached", input: { mode: "attach", boxRef: BOX_ID } },
					c,
				);
				const remote = await account.listRemoteBoxes!({}, c);
				assert.deepEqual(api.labels, { team: "dev", "pi-roam": "true" });
				assert.equal(remote.length, 1);
				assert.equal(remote[0]?.name, "dev-box");
				const box = await c.get(CubicleBox.contract, { workspace: pi, thing: thing as CubicleBoxId });
				await assert.rejects(account.changeRemoteBox!({ ...target, org: "other", change: { kind: "pause" } }, c));
				await assert.rejects(
					account.changeRemoteBox!({ ...target, change: { kind: "rename", name: "bad name" } }, c),
				);
				await account.changeRemoteBox!({ ...target, change: { kind: "pause" } }, c);
				await until(box.boxState!, (v) => v === "paused", within("paused from settings", c));
				await account.changeRemoteBox!({ ...target, change: { kind: "start" } }, c);
				await until(box.boxState!, (v) => v === "running", within("resumed from settings", c));
				await account.changeRemoteBox!({ ...target, change: { kind: "rename", name: "build-box" } }, c);
				await until(box.boxName!, (v) => v === "build-box", within("renamed from settings", c));
				assert.equal((await account.listRemoteBoxes!({}, c))[0]?.name, "build-box");
				await assert.rejects(account.changeRemoteBox!({ ...target, change: { kind: "pause" } }, c));
			},
			ctx,
			{ principal: me },
		);
	});
	it("creates a labeled Box, manages its lifecycle, and disconnects", async () => {
		const { me, pi, accountId } = await configureAccount();
		const { thing: boxThingId } = await server.host.root(
			async (c) => {
				const ws = await c.get(Workspace, { workspace: pi });
				return ws.makeThing!(
					{
						kind: CubicleBox.name,
						name: "My Dev Box",
						input: { mode: "create", boxName: "my-dev", size: "small" },
					},
					c,
				);
			},
			ctx,
			{ principal: me },
		);

		await server.host.root(
			async (c) => {
				const box = await c.get(CubicleBox.contract, { workspace: pi, thing: boxThingId as CubicleBoxId });
				await until(box.boxId!, (v) => v === BOX_ID, within("boxId", c));
				await until(box.boxName!, (v) => v === "my-dev", within("boxName", c));
				await until(box.boxState!, (v) => v === "running", within("running", c));
				await until(box.sshHost!, (v) => v === "ssh.cubicle.sh", within("sshHost", c));

				assert.deepEqual(api.labels, { "pi-roam": "true" });
				const account = await c.get(CubicleAccount.contract, { workspace: pi, thing: accountId });
				const listed = await account.listRemoteBoxes!({}, c);
				assert.equal(listed[0]?.name, "my-dev");
				await box.pause!({ includeMemory: true }, c);
				await until(box.boxState!, (v) => v === "paused", within("paused", c));

				await box.start!({}, c);
				await until(box.boxState!, (v) => v === "running", within("started", c));

				const snap = await box.snapshot!({ name: "checkpoint-1" }, c);
				assert.equal(snap.name, "checkpoint-1");
				assert.equal(snap.state, "complete");

				const ws = await c.get(Workspace, { workspace: pi });
				const { thing: previewId } = await ws.makeThing!(
					{
						kind: CubiclePreview.name,
						name: "App :3000",
						input: { box: boxThingId as CubicleBoxId, port: 3000, path: "/dashboard" },
					},
					c,
				);
				const preview = await c.get(CubiclePreview.contract, {
					workspace: pi,
					thing: previewId as CubiclePreviewId,
				});

				assert.ok(preview.browserLink && preview.url);
				await until(
					preview.browserLink,
					(v) => v.includes("/_cubicle/auth?next=%2Fdashboard#tok-3000"),
					within("preview url", c),
				);
				assert.equal(await until(preview.url, (v) => v !== "", c), "https://p3000.preview.cubicle.sh/dashboard");
				await preview.navigate!({ path: "/settings" }, c);
				await until(
					preview.browserLink,
					(v) => v.includes("/_cubicle/auth?next=%2Fsettings#tok-3000"),
					within("navigated preview url", c),
				);

				await box.deleteRemote!({}, c);
				assert.equal(await (await c.get(Things, {})).nameOf({ thing: boxThingId }, c), null);
			},
			ctx,
			{ principal: me },
		);
		assert.equal(api.deleted, true);

		await server.host.root(
			async (c) => {
				const account = await c.get(CubicleAccount.contract, { workspace: pi, thing: accountId });
				await account.disconnect!({}, c);
				await until(account.configured!, (v) => v === false, within("disconnected", c));
			},
			ctx,
			{ principal: me },
		);
	});
});

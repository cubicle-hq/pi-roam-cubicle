// A fake Cubicle API for server tests (TDD D19). Each slice adds the routes its tests call; server.test.ts keeps its own.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { text } from "node:stream/consumers";
import { arr, int, num, obj, str } from "@earendil-works/pi-roam/v1";
import type { MadeRecords } from "../src/server/boxes.ts";
import type { StoredMade } from "../src/server/store.ts";
import { fits } from "../src/shared/fits.ts";

/** A server's address once it listens on a TCP port. */
const Listening = obj({ port: int() }, { open: true });

/** A device sign-in's request, and a command's. */
const DeviceRequest = obj({ scope: arr(str()) }, { open: true });

const CommandRequest = obj({ argv: arr(str()), timeoutSeconds: num() }, { open: true });

/** The connection an application key carries on `GET /v1/me`. */
export type FakeConnection = { id: string; applicationId: string; org: { name: string }; permissions: string[] };

const apiKey = "cbk_fake_application_key";

/** A gateway key the plugin's format check accepts. */
export const fakeGatewayKey = `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${"A".repeat(43)}`;

/** A Box the fake holds, with the fields the plugin reads. */
export type FakeBox = { id: string; name: string; size: string; state: string; labels?: Record<string, string> } & {
	snapshotId?: string;
	pauseOnIdleSeconds?: number;
	lastActivityAt?: string;
	/** When Cubicle's own idle pause falls due. */
	pauseAt?: string;
	environment?: string;
};

/** A snapshot the fake holds, with whether it kept the Box's memory, and the Box it was taken from. */
export type FakeSnapshot = { id: string; name: string; includeMemory: boolean; box?: { id: string; name: string } } & {
	size?: string;
};

type FakeOptions = {
	connection: FakeConnection;
	/** Answers `GET /v1/me` as an org API key of this scope, which carries no connection. */
	orgKeyScope?: "read" | "write";
	boxes?: FakeBox[];
	snapshots?: FakeSnapshot[];
	/** Environments a Box may be attached to. */
	environments?: string[];
	/** How many Box deletes the fake refuses first, as Cubicle does while a new snapshot still uploads. */
	deletesRefusedWhileUploading?: number;
	/** How many pauses the fake answers with the Box starting, as when a reconnect woke it meanwhile. */
	pausesRefusedAsStarting?: number;
	/** How long a pause takes before the Box reads paused; at once by default. */
	pauseMs?: number;
	/** What a command prints; nothing by default. */
	stdoutOf?: (argv: string[]) => string;
	/** What a command exits with; 0 by default. */
	exitCodeOf?: (argv: string[]) => number;
	/** Runs each command on this machine, ending it as timed out after its `timeoutSeconds`; writes files here too. */
	runCommands?: boolean;
	/** Refuses every snapshot delete, as Cubicle might while it's busy. */
	refuseSnapshotDeletes?: boolean;
	/** How many snapshots the org may keep; unlimited by default. */
	snapshotLimit?: number;
	/** What `GET /v1/box-sizes` lists, and the sizes the org's plan allows; `GET /v1/base-images` lists Debian server. */
	sizes?: { id: string; vcpus: number; memoryMiB: number; diskGiB: number }[];
	allowedBoxSizes?: string[];
};

/** The plugin's made records in a map, by make key, as the store keeps them. */
export function memoryRecords(entries: Record<string, StoredMade> = {}) {
	const saved = new Map(Object.entries(entries));

	const records: MadeRecords = {
		get: async (key) => saved.get(key),
		set: async (key, made) => void saved.set(key, made),
		retire: async (key) => void saved.delete(key),
	};

	return { saved, records };
}

/** Starts the fake on a free local port, answering for one application key with `connection`. */
export async function fakeCubicle({ connection, boxes = [], snapshots = [], ...options }: FakeOptions) {
	const org = connection.org.name;
	const environments = options.environments ?? [];
	const quotas = { maxSavedSnapshots: options.snapshotLimit ?? null, allowedBoxSizes: options.allowedBoxSizes ?? [] };
	let deletesToRefuse = options.deletesRefusedWhileUploading ?? 0;
	let pausesToRefuse = options.pausesRefusedAsStarting ?? 0;
	const made: FakeBox[] = [];
	const commands: string[][] = [];
	/** What the plugin wrote through the files API, by `<box id>:<path>`. */
	const files = new Map<string, string>();
	/** The ID of each Box the plugin started, in order. */
	const starts: string[] = [];
	/** Each preview the plugin opened, in order. */
	const previews: { boxId: string; port: number }[] = [];
	const restores: string[] = []; // the ID of each snapshot the plugin restored, in order
	const createsByIdempotencyKey = new Map<string, FakeBox>();
	const deviceScopes: string[][] = []; // the scope of each sign-in the plugin started, in order
	const pauseAsked = Promise.withResolvers<void>(); // settles at the first pause request, before the pause takes effect

	/** Resolves each wait once the plugin opened its count of previews. */
	const previewWaits: { count: number; resolve: () => void }[] = [];

	const answer = async (req: IncomingMessage, res: ServerResponse) => {
		const url = new URL(req.url ?? "/", "http://127.0.0.1");
		const route = `${req.method} ${url.pathname}`;

		const json = <T>(status: number, data: T) => {
			res.writeHead(status, { "content-type": "application/json" });
			res.end(JSON.stringify(data));
		};

		if (route === "POST /v1/auth/device") {
			const body: unknown = JSON.parse(await text(req));
			assert.ok(fits(DeviceRequest, body));
			const { scope } = body;
			deviceScopes.push(scope);

			// As Cubicle does: asking for boxes:exec refuses the whole sign-in.
			if (scope.includes("boxes:exec")) {
				return json(400, { error: { code: "invalid_scope", message: "Pi Roam may not request boxes:exec" } });
			}

			const verificationUriComplete = "https://cubicle.sh/device?code=ABCD-1234";

			return json(200, {
				deviceCode: "device-1",
				userCode: "ABCD-1234",
				verificationUriComplete,
				expiresIn: 600,
				interval: 2,
			});
		}

		if (req.headers.authorization !== `Bearer ${apiKey}`) {
			return json(401, { error: { code: "unauthenticated", message: "Invalid API key" } });
		}

		if (route === "GET /v1/me") {
			return json(200, {
				id: "key-1",
				identity: `${org}/pi-roam`,
				orgs: [{ id: "org-1", name: org, quotas }],
				apiKey: options.orgKeyScope
					? { id: "key-1", orgId: "org-1", scope: options.orgKeyScope }
					: { id: "key-1", orgId: "org-1", scope: "application", connection },
				sshGateway: { host: "ssh.cubicle.sh", publicKey: fakeGatewayKey },
			});
		}

		if (route === "GET /v1/box-sizes") {
			return json(200, { items: options.sizes ?? [], next: null });
		}

		if (route === "GET /v1/base-images") {
			return json(200, { items: [{ id: "debian-cloud", name: "Debian server", available: true }], next: null });
		}

		if (route === "GET /v1/boxes") {
			const labels = url.searchParams.getAll("label").map((label) => label.split(":"));
			const items = boxes.filter((box) => labels.every(([key = "", value]) => box.labels?.[key] === value));

			return json(200, { items: items.map((box) => ({ ...box, org: { name: org } })), next: null });
		}

		if (route === "GET /v1/snapshots") {
			const items = snapshots.map(({ box = { id: "", name: "" }, ...snapshot }) => ({ ...snapshot, box }));

			return json(200, { items, next: null });
		}

		// Same Idempotency-Key, same Box, as Cubicle answers for 7 days.
		const repeated = createsByIdempotencyKey.get(String(req.headers["idempotency-key"]));

		if (route === "POST /v1/boxes" && repeated) {
			return json(200, { ...repeated, org: { name: org } });
		}

		if (route === "POST /v1/boxes") {
			const { size, labels, snapshotId, pauseOnIdleSeconds } = JSON.parse(await text(req));
			const name = `box-${made.length + 1}`;
			const ssh = { host: null }; // so no test reaches a gateway
			const box = { id: randomUUID(), name, size, state: "running", labels, snapshotId, pauseOnIdleSeconds, ssh };
			createsByIdempotencyKey.set(String(req.headers["idempotency-key"]), box);
			boxes.push(box);
			made.push(box);

			return json(201, { ...box, org: { id: "org-1", name: org }, failure: null });
		}

		const snapshot = snapshots.find((each) => route === `DELETE /v1/snapshots/${each.id}`);

		if (snapshot && options.refuseSnapshotDeletes) {
			return json(409, { error: { code: "box_busy", message: "snapshot is busy" } });
		}

		if (snapshot) {
			snapshots.splice(snapshots.indexOf(snapshot), 1);

			return res.writeHead(204).end();
		}

		const asked = snapshots.find((each) => url.pathname.startsWith(`/v1/snapshots/${each.id}`));
		const source = boxes.find((each) => each.id === asked?.box?.id);

		if (asked && req.method === "GET") {
			return json(200, { box: { id: "", name: "" }, ...asked, state: "complete", memorySaved: asked.includeMemory });
		}

		if (asked && source && route.endsWith("/restore")) {
			restores.push(asked.id);

			const restored = { labels: {}, ssh: { host: null }, ...source };

			return json(200, { ...restored, org: { name: org }, memorySaved: false, failure: null });
		}

		const environment = /^DELETE \/v1\/orgs\/[^/]+\/environments\/([^/]+)$/.exec(route)?.[1] ?? "";

		if (environments.includes(environment)) {
			environments.splice(environments.indexOf(environment), 1);

			return res.writeHead(204).end();
		}

		const [, method, id, action] = /^(GET|POST|PUT|PATCH|DELETE) \/v1\/boxes\/([^/]+)\/?(\w*)$/.exec(route) ?? [];
		const box = boxes.find((each) => each.id === id);
		// With no SSH host, as made Boxes have, so no test reaches a gateway.
		const info = (each: FakeBox) => ({ labels: {}, ssh: { host: null }, ...each, org: { name: org }, failure: null });

		if (box && method === "GET") {
			json(200, { ...info(box), memorySaved: false });

			// A Box that was starting has booted by the next read.
			if (box.state === "starting") {
				box.state = "running";
			}

			return;
		}

		if (box && method === "PATCH") {
			const { environment } = JSON.parse(await text(req));

			if (!environments.includes(environment)) {
				return json(404, { error: { code: "not_found", message: "environment not found" } });
			}

			box.environment = environment;

			return json(200, { ...box, org: { name: org } });
		}

		if (box && method === "POST" && action === "resize") {
			const { size } = JSON.parse(await text(req));
			box.size = size;

			if (box.state === "running") {
				box.state = "starting";
			}

			return json(202, { size, state: box.state, memorySaved: false });
		}

		if (box && method === "POST" && action === "start") {
			starts.push(box.id);
			box.state = "running";

			return json(200, { ...info(box), memorySaved: false });
		}

		if (box && method === "POST" && action === "restart") {
			box.state = "starting";

			return json(202, { labels: {}, ...box, org: { name: org }, memorySaved: false, failure: null });
		}

		if (box && method === "POST" && action === "pause" && pausesToRefuse-- > 0) {
			return json(200, { labels: {}, ...box, state: "starting", org: { name: org }, failure: null });
		}

		if (box && method === "POST" && action === "pause") {
			pauseAsked.resolve();
			await new Promise((resolve) => {
				setTimeout(resolve, options.pauseMs ?? 0);
			});
			box.state = "paused";

			return json(200, { labels: {}, ...box, org: { name: org }, memorySaved: true, failure: null });
		}

		if (box && method === "POST" && action === "commands" && options.runCommands) {
			const body: unknown = JSON.parse(await text(req));
			assert.ok(fits(CommandRequest, body));
			const { argv, timeoutSeconds } = body;
			const [program = "", ...args] = argv;
			const ran = spawnSync(program, args, { encoding: "utf8", timeout: timeoutSeconds * 1000 });

			// spawnSync ends a command past its timeout with SIGTERM.
			const ended = ran.signal
				? { state: "timeout", failure: "timed out" }
				: { state: "complete", exitCode: ran.status };

			return json(200, { id: randomUUID(), argv, ...ended, stdout: ran.stdout, stderr: ran.stderr });
		}

		if (box && method === "POST" && action === "commands") {
			const { argv } = JSON.parse(await text(req));
			commands.push(argv);
			const stdout = options.stdoutOf?.(argv) ?? "";
			const exitCode = options.exitCodeOf?.(argv) ?? 0;

			return json(200, { id: randomUUID(), argv, state: "complete", exitCode, stdout, stderr: "" });
		}

		if (box && method === "PUT" && action === "files") {
			const path = url.searchParams.get("path") ?? "";
			const bytes = await text(req);
			files.set(`${box.id}:${path}`, bytes);

			if (options.runCommands) {
				await writeFile(path, bytes, { mode: 0o600 });
			}

			return json(200, { name: path.split("/").at(-1), path, type: "file", mode: "0600" });
		}

		if (box && method === "POST" && action === "previews") {
			const { port } = JSON.parse(await text(req));
			previews.push({ boxId: box.id, port });

			for (const wait of previewWaits) {
				if (previews.length >= wait.count) {
					wait.resolve();
				}
			}

			const url = `https://${box.id.replaceAll("-", "")}.cubiclebox.sh`;
			// Opening a port again rotates its token, as Cubicle does: the nth open of a port gives token n.
			const opens = previews.filter((open) => open.boxId === box.id && open.port === port).length;
			const token = `preview-token-${port}-${opens}`;

			return json(201, { port, url, token, browserUrl: `${url}/_cubicle/auth#${token}`, expiresAt: null });
		}

		// A fork inherits its source's labels; the request's labels override them, and null removes one, as Cubicle does.
		if (box && method === "POST" && action === "fork") {
			const asked = Object.entries<string | null>(JSON.parse(await text(req)).labels ?? {});
			const inherited = Object.entries({ ...box.labels, ...Object.fromEntries(asked) });
			const labels = Object.fromEntries(inherited.filter((label): label is [string, string] => label[1] !== null));
			const forked = { ...box, id: randomUUID(), name: `${box.name}-fork`, state: "running", labels };
			boxes.push(forked);
			made.push(forked);

			return json(201, info(forked));
		}

		if (box && method === "POST" && action === "snapshots") {
			const { name, includeMemory } = JSON.parse(await text(req));
			const snapshot = { id: randomUUID(), name, includeMemory };
			snapshots.push(snapshot);

			return json(201, { ...snapshot, state: "complete", memorySaved: includeMemory, box });
		}

		if (box && method === "DELETE" && deletesToRefuse-- > 0) {
			return json(409, { error: { code: "box_busy", message: "snapshot still uploading to durable storage" } });
		}

		if (box && method === "DELETE") {
			boxes.splice(boxes.indexOf(box), 1);

			return res.writeHead(204).end();
		}

		json(404, { error: { code: "not_found", message: `Unhandled ${route}` } });
	};

	const server = createServer((req, res) => void answer(req, res));

	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", resolve);
	});
	const address = server.address();
	assert.ok(fits(Listening, address), "the server listens on a TCP port");
	const { port } = address;

	return {
		url: `http://127.0.0.1:${port}`,
		apiKey,
		boxes,
		snapshots,
		environments,
		made,
		commands,
		files,
		starts,
		previews,
		restores,
		deviceScopes,
		firstPauseAsked: pauseAsked.promise,
		/** Settles once the plugin opened `count` previews. */
		previewsOpened(count: number) {
			const opened = Promise.withResolvers<void>();

			if (previews.length >= count) {
				opened.resolve();
			}

			previewWaits.push({ count, resolve: opened.resolve });

			return opened.promise;
		},
		refuseDeletes(count: number) {
			deletesToRefuse = count;
		},
		close() {
			server.closeAllConnections();

			return new Promise<void>((resolve) => {
				server.close(() => resolve());
			});
		},
	};
}

type FakeSetupUnit = { exitStatus?: number; log?: string; head?: string; running?: boolean; startedBefore?: boolean };

/**
 * A build's setup unit on the fake's builder, as `stdoutOf` answers for it: not there until the build starts it (or
 * `startedBefore`), then running until `end()` when `running`, then ended with `exitStatus`, journal `log` and `head`.
 * `readTwiceRunning` settles once the build has read the unit running twice, so it waited between reads.
 */
export function setupUnit({
	exitStatus = 0,
	log = "",
	head = "",
	running = false,
	startedBefore = false,
}: FakeSetupUnit = {}) {
	const starts: string[][] = [];
	const started = Promise.withResolvers<void>();
	const readTwiceRunning = Promise.withResolvers<void>();
	let ended = !running;
	let runningReads = 0;

	const stdoutOf = (argv: string[]) => {
		const command = argv.join(" ");

		if (command.includes("systemd-run")) {
			starts.push(argv);
			started.resolve();
		}

		if (!command.includes("systemctl show")) {
			return "";
		}

		const loaded = startedBefore || starts.length > 0;
		const ends = exitStatus === 0 ? ["active", "exited"] : ["failed", "failed"];
		const [active, sub] = !loaded ? ["inactive", "dead"] : ended ? ends : ["active", "running"];

		if (sub === "running" && ++runningReads === 2) {
			readTwiceRunning.resolve();
		}

		const state = `LoadState=${loaded ? "loaded" : "not-found"}\nActiveState=${active}\nSubState=${sub}`;

		return `${state}\nResult=${exitStatus === 0 ? "success" : "exit-code"}\nExecMainStatus=${exitStatus}\nHead=${head}\n${log}`;
	};

	const end = () => {
		ended = true;
	};

	return { stdoutOf, starts, started: started.promise, readTwiceRunning: readTwiceRunning.promise, end };
}

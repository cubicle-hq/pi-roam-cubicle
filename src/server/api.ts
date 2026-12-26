// How server modules reach Cubicle: the account's key and SDK client, and the calls SDK 0.5.1 lacks (TDD D18).

import { join } from "node:path";
import { CubicleApiError } from "@cubicle-hq/sdk";
import {
	type Context,
	type Ctx,
	invalid,
	obj,
	opt,
	type PiRoamPrincipal,
	type Schema,
	type Self,
	str,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import type { BoxOptions, BoxSize, SnapshotQuota } from "../contract.ts";
import { CubicleAccountId, IMAGES, SIZES } from "../contract.ts";
import { messages } from "../messages.ts";
import { fits } from "../shared/fits.ts";
import { apiEndpoint, type CubicleClient, type CubicleClientFactory, defaultClientFactory } from "./client.ts";
import { type BoxRunner, commandsRunner } from "./runner.ts";
import { CubicleStore, emptyAccount, type StoredAccount } from "./store.ts";

export type CubicleKey = { apiUrl: string; apiKey: string };

export type UseCubicle<T> = (client: CubicleClient, account: StoredAccount, apiKey: string) => Promise<T>;

export type UseRunner<T> = (runner: BoxRunner, client: CubicleClient, account: StoredAccount) => Promise<T>;

/** Builds the Cubicle client of a server object; call it in the object's factory. */
export function cubicleApi(self: Self<PiRoamPrincipal>, factory: CubicleClientFactory = defaultClientFactory) {
	const store = self.get(CubicleStore, {});
	const secrets = self.get(Secrets, {});
	// Fixed for the object's life, so pending approvals and tokens keep their Controller.
	const controllerUrl = apiEndpoint(join(self.registry(ServerRuntime).value.dataDir, "cubicle"));
	const createClient: CubicleClientFactory = (options) => factory({ ...options, apiUrl: controllerUrl });

	async function findAccountId(ctx: Context): Promise<CubicleAccountId> {
		const meta = await store.meta.get("default", ctx);

		if (meta === undefined || meta.activeAccount === "" || !fits(CubicleAccountId, meta.activeAccount)) {
			throw invalid("args", "cubicle: no Cubicle account configured", {
				message: messages.message("notConfigured"),
			});
		}

		return meta.activeAccount;
	}

	async function readAccount(accountId: CubicleAccountId, ctx: Context): Promise<StoredAccount> {
		return (await store.accounts.get(accountId, ctx)) ?? emptyAccount();
	}

	/** Runs `use` with a client for `accountId`, the active account by default. */
	async function withCubicle<T>(ctx: Context, use: UseCubicle<T>, accountId?: CubicleAccountId): Promise<T> {
		const id = accountId ?? (await findAccountId(ctx));
		const account = await readAccount(id, ctx);
		const endpoint = account.managed?.endpoint ?? account.apiUrl;

		if (account.apiKeyToken && endpoint && endpoint.replace(/\/+$/, "") !== controllerUrl) {
			throw new Error("Restore the original Cubicle endpoint before using this connection.");
		}

		if (account.apiKeyToken === "") {
			throw invalid("args", "cubicle: API key not configured", {
				message: messages.message("notConfigured"),
			});
		}

		return withSecret(
			secrets,
			{ thing: id, token: account.apiKeyToken },
			async (bytes) => {
				const apiKey = new TextDecoder().decode(bytes).trim();
				const client = account.org === "" ? createClient({ apiKey }) : createClient({ apiKey, org: account.org });

				return use(client, account, apiKey);
			},
			ctx,
		);
	}

	/** Runs `use` with the runner for the plugin's jobs on Boxes, beside `withCubicle`'s client and account. */
	async function withRunner<T>(ctx: Ctx, use: UseRunner<T>, accountId?: CubicleAccountId) {
		const id = accountId ?? (await findAccountId(ctx));
		const ssh = sshRoutes.get(controllerUrl);

		return withCubicle(
			ctx,
			async (client, account) => {
				// Cubicle refuses boxes:exec to the pi-roam sign-in, so a person's sign-in runs its jobs over SSH.
				const overSsh = ssh && account.managed && !(await canExec(client, account));

				return use(overSsh ? ssh(client, id, ctx) : commandsRunner(client), client, account);
			},
			id,
		);
	}

	return { controllerUrl, createClient, findAccountId, readAccount, withCubicle, withRunner };
}

type SshRunnerFor = (client: CubicleClient, account: CubicleAccountId, ctx: Ctx) => BoxRunner;

/** Each Pi's SSH runner for an account, by its Controller URL; access.ts adds it, so every runner shares its gate. */
const sshRoutes = new Map<string, SshRunnerFor>();

/** Sends the jobs of a sign-in without boxes:exec on the Pi with `controllerUrl` through `route`. */
export const routeSsh = (controllerUrl: string, route: SshRunnerFor) => void sshRoutes.set(controllerUrl, route);

/** Each credential's canExec answer, by its vault token and the account's revision, which every reconnect moves on. */
const execByRevision = new Map<string, boolean>();

/**
 * Whether `account`'s credential may use Cubicle's commands API: a write org API key, or a connection that lists
 * boxes:exec. Cubicle refuses boxes:exec to the pi-roam sign-in, so a person's sign-in reads false.
 */
export async function canExec(client: CubicleClient, account: StoredAccount): Promise<boolean> {
	const credential = `${account.apiKeyToken}@${account.revision}`;
	const known = execByRevision.get(credential);

	if (known !== undefined) {
		return known;
	}

	const { apiKey } = await client.me();
	const can = apiKey?.scope === "write" || apiKey?.connection?.permissions.includes("boxes:exec") === true;

	execByRevision.set(credential, can);

	return can;
}

/** A refusal's JSON: its code, message and reason, and any other field as its detail. */
const Refusal = obj(
	{ error: opt(obj({ code: opt(str()), message: opt(str()), reason: opt(str()) }, { open: true })) },
	{ open: true },
);

/**
 * A JSON request the SDK has no method for, its answer checked against `answer`; only a POST sends `body`. A refusal
 * throws the SDK's `CubicleApiError`, as does an answer `answer` doesn't fit.
 */
export async function raw<S extends Schema>(
	key: CubicleKey,
	method: "GET" | "POST",
	path: string,
	answer: S,
	body?: { size: BoxSize },
) {
	const init = {
		method,
		redirect: "error" as const,
		headers: { authorization: `Bearer ${key.apiKey}`, "content-type": "application/json" },
	};

	const response = await fetch(
		`${key.apiUrl}${path}`,
		method === "POST" && body ? { ...init, body: JSON.stringify(body) } : init,
	);

	const data: unknown = await response.json().catch(() => ({}));

	if (response.ok && fits(answer, data)) {
		return data;
	}

	const refusal = fits(Refusal, data) ? data.error : undefined;
	const { code = "http_error", message = response.statusText, reason, ...detail } = refusal ?? {};
	throw new CubicleApiError(response.status, code, message, reason, detail, undefined);
}

/** The snapshot slots of `org`, or of the key's org when it's "": the limit, and every snapshot holding a slot. */
export async function snapshotQuota(client: CubicleClient, org: string): Promise<SnapshotQuota> {
	const max = (await quotasOf(client, org))?.maxSavedSnapshots;
	const holders: SnapshotQuota["holders"] = [];

	for await (const { id, name, box } of client.snapshots.list()) {
		holders.push({ id, name, box: box.name, boxId: box.id, project: name.startsWith("pi-roam-") });
	}

	// An unlimited org reads null, which the answer leaves out.
	return max === null || max === undefined ? { holders } : { max, holders };
}

/** Snapshot `id`, once it's one taken from Box `boxId`: a Box's page acts only on its own snapshots. */
export async function snapshotOf(client: CubicleClient, boxId: string, id: string, signal?: AbortSignal) {
	const snapshot = await client.snapshots.get(id, { signal });

	if (snapshot.box.id !== boxId) {
		throw invalid("args", `cubicle: snapshot ${id} wasn't taken from this Box`);
	}

	return snapshot;
}

/** Restores `snapshot` onto Box `boxId`; a running Box boots again from it and a paused one stays paused (no wake). */
export async function restoreSnapshot(client: CubicleClient, boxId: string, snapshot: string, signal?: AbortSignal) {
	await snapshotOf(client, boxId, snapshot, signal);

	return client.snapshots.restore(snapshot, { signal });
}

/** The quotas of `org`, or of the key's org when it's "". */
async function quotasOf(client: CubicleClient, org: string) {
	const me = await client.me();
	const orgOfKey = org || me.apiKey?.orgId;

	return me.orgs.find(({ id, name }) => id === orgOfKey || name === orgOfKey)?.quotas;
}

/** Cubicle's sizes and base images, leaving out any this plugin's contract doesn't name yet. */
export async function boxOptions(client: CubicleClient, org: string): Promise<BoxOptions> {
	const { boxes } = client;
	const [quotas, sizes, images] = await Promise.all([quotasOf(client, org), boxes.sizes(), boxes.baseImages()]);
	const allowed = quotas?.allowedBoxSizes ?? SIZES;

	return {
		sizes: sizes.flatMap(({ id, vcpus, memoryMiB, diskGiB }) =>
			SIZES.includes(id) ? [{ id, vcpus, memoryMiB, diskGiB, allowed: allowed.includes(id) }] : [],
		),
		images: images.flatMap(({ id, name, available }) => (IMAGES.includes(id) ? [{ id, name, available }] : [])),
	};
}

/** Boots a Box fresh from disk, dropping its memory, and waits until it runs; its disk, previews and Environment stay. */
export async function restart(client: CubicleClient, key: CubicleKey, boxId: string, signal?: AbortSignal) {
	await raw(key, "POST", `/v1/boxes/${encodeURIComponent(boxId)}/restart`, obj({}, { open: true }));

	return client.boxes.waitUntilReady(boxId, { signal });
}

type Resize = { boxId: string; size: BoxSize; signal?: AbortSignal | undefined };

/** Resizes a Box in place, losing its memory; a running Box boots again, a paused one stays paused. */
export async function resize(client: CubicleClient, key: CubicleKey, { boxId, size, signal }: Resize) {
	const path = `/v1/boxes/${encodeURIComponent(boxId)}/resize`;
	const { state } = await raw(key, "POST", path, obj({ state: opt(str()) }, { open: true }), { size });

	return state === "paused" ? client.boxes.get(boxId, { signal }) : client.boxes.waitUntilReady(boxId, { signal });
}

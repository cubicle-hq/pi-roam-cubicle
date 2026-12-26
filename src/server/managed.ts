// Device codes and bearer credentials stay on the Pi. The browser only sees the short user code.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { type ApplicationPermission, CubicleApiError } from "@cubicle-hq/sdk";
import type { Problem } from "@earendil-works/pi-roam/v1";
import { messages } from "../messages.ts";
import type { CubicleClient } from "./client.ts";
import type { ManagedIdentity } from "./store.ts";

const run = promisify(execFile);
const clientId = "pi-roam";

const sshPermissions: ApplicationPermission[] = ["boxes:read", "boxes:write", "boxes:connect"];

// Reset, Delete and the 7-day sweep need this; a grant made before it was asked for still reaches Boxes. Cubicle refuses
// the whole sign-in when pi-roam asks for boxes:exec, so jobs on a sign-in can't use the commands API (canExec in api.ts).
const boxPermissions: ApplicationPermission[] = ["boxes:delete"];

const permissions = [...sshPermissions, ...boxPermissions];

function scopeOf({ writer, allowEnvironments }: { writer: boolean; allowEnvironments: boolean }) {
	if (writer) {
		return ["environments:write"];
	}

	if (allowEnvironments) {
		return [...permissions, "environments:read", "environments:use"];
	}

	return permissions;
}

export type Approval = {
	application: string;
	deviceCode: string;
	userCode: string;
	verificationUriComplete: string;
	expiresAt: number;
	interval: number;
	nextPoll: number;
};
type Grant = {
	token: string;
	tokenType: string;
	expiresAt: string;
	connection: { id: string; applicationId: string; org: { name: string } };
};

async function post(endpoint: string, path: string, body: object, token?: string, signal?: AbortSignal) {
	return fetch(`${endpoint}/v1/auth/${path}`, {
		method: "POST",
		redirect: "error",
		signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
		headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
		body: JSON.stringify(body),
	});
}

export async function beginApproval(
	endpoint: string,
	allowEnvironments: boolean,
	signal?: AbortSignal,
	writer = false,
): Promise<Approval> {
	const application = writer ? "pi-roam-secrets" : clientId;
	const response = await post(
		endpoint,
		"device",
		{
			clientId: application,
			scope: scopeOf({ writer, allowEnvironments }),
		},
		undefined,
		signal,
	);
	if (!response.ok) throw new Error(`Cubicle could not start Pi Roam authorization (${response.status}).`);
	const data = (await response.json()) as {
		verificationUriComplete: string;
		deviceCode: string;
		userCode: string;
		interval: number;
		expiresIn: number;
	};
	const url = new URL(data.verificationUriComplete);
	if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))
		throw new Error("Invalid Cubicle approval URL.");
	if (!data.deviceCode || !data.userCode || !Number.isFinite(data.expiresIn) || !Number.isFinite(data.interval))
		throw new Error("Invalid device response.");
	const interval = Math.max(1, data.interval) * 1000;
	return {
		...data,
		application,
		interval,
		nextPoll: Date.now() + interval,
		expiresAt: Date.now() + data.expiresIn * 1000,
	};
}

export async function pollApproval(endpoint: string, attempt: Approval, signal?: AbortSignal): Promise<Grant | null> {
	if (Date.now() >= attempt.expiresAt) throw new Error("Approval timed out. Connect again.");
	if (Date.now() < attempt.nextPoll) return null;
	attempt.nextPoll = Date.now() + attempt.interval;
	const response = await post(endpoint, "device/token", { deviceCode: attempt.deviceCode }, undefined, signal);
	if (response.status === 429) {
		attempt.nextPoll = Date.now() + Math.max(5, Number(response.headers.get("retry-after")) || 5) * 1000;
		return null;
	}
	if (!response.ok) {
		const error = (await response.json()) as { error?: { code?: string } };
		if (error.error?.code === "authorization_pending") return null;
		throw new Error("Cubicle authorization was denied or expired. Connect again.");
	}
	const grant = (await response.json()) as Grant;
	if (
		grant.tokenType !== "api_key" ||
		!grant.token ||
		grant.connection?.applicationId !== attempt.application ||
		!grant.connection.id ||
		!grant.connection.org?.name ||
		!(Date.parse(grant.expiresAt) > Date.now())
	)
		throw new Error("Invalid Cubicle application grant.");
	return grant;
}

export async function signOut(endpoint: string, token: string) {
	const response = await post(endpoint, "logout", {}, token);
	if (!response.ok && response.status !== 401)
		throw new Error("Cubicle could not revoke this installation’s token. Retry disconnect.");
}

export async function gatewayFor(client: CubicleClient, connectionId: string, org: string) {
	const me = await client.me();
	const connection = me.apiKey?.connection;
	if (
		connection?.applicationId !== clientId ||
		connection.id !== connectionId ||
		!sshPermissions.every((p) => connection.permissions.includes(p)) ||
		!me.orgs.some((o) => o.name === org)
	)
		throw new Error("Reconnect Cubicle to authorize this organization and SSH access.");
	const missing = boxPermissions.filter((p) => !connection.permissions.includes(p));
	// The published SDK predates the optional gateway identity on /v1/me.
	const gateway = (me as typeof me & { sshGateway?: { host: string; publicKey: string } }).sshGateway;
	if (
		!gateway ||
		!/^[a-z0-9][a-z0-9.-]*$/.test(gateway.host) ||
		!/^ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43}$/.test(gateway.publicKey)
	)
		throw new Error("The Cubicle Controller must publish a verified SSH Gateway public key.");

	return { host: gateway.host, publicKey: gateway.publicKey, missing };
}

/** The account problem that asks a person to reconnect, or null when the grant lacks nothing. */
export function missingPermissionsProblem(missing: readonly ApplicationPermission[]): Problem | null {
	if (missing.length === 0) {
		return null;
	}

	const names = missing.join(" and ");

	return { message: messages.message("reconnectForPermissions", names), details: names };
}

export function identityPath(dir: string, file: string) {
	if (!/^[a-f0-9-]{36}$/.test(file)) throw new Error("Invalid managed identity.");
	return join(dir, "identities", file);
}
export async function removeFiles(dir: string, file: string) {
	const path = identityPath(dir, file);
	await Promise.all([rm(path, { force: true }), rm(`${path}.pub`, { force: true })]);
}

export async function unregister(client: CubicleClient, keyId: string) {
	try {
		await client.sshKeys.remove(keyId);
	} catch (error) {
		if (!(error instanceof CubicleApiError && error.status === 404)) throw error;
	}
}

export async function provision(dir: string, client: CubicleClient) {
	const file = randomUUID();
	const path = identityPath(dir, file);
	await mkdir(join(dir, "identities"), { recursive: true, mode: 0o700 });
	try {
		await run("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", `pi-roam-${file}`, "-f", path], {
			timeout: 10000,
		});
		await chmod(path, 0o600);
		const key = await client.sshKeys.add((await readFile(`${path}.pub`, "utf8")).trim());
		return { file, keyId: key.id, fingerprint: key.fingerprint };
	} catch (error) {
		await removeFiles(dir, file);
		throw error;
	}
}

export async function verifyIdentity(
	dir: string,
	client: CubicleClient,
	identity: Pick<ManagedIdentity, "file" | "keyId">,
) {
	const { stdout } = await run("ssh-keygen", ["-y", "-P", "", "-f", identityPath(dir, identity.file)], {
		timeout: 10000,
	});
	const publicKey = stdout.trim().split(/\s+/).slice(0, 2).join(" ");
	if (!(await client.sshKeys.list()).some((key) => key.id === identity.keyId && key.publicKey === publicKey))
		throw new Error("Managed SSH key is missing on Cubicle. Rotate the key.");
}

// canExec: whether an account's credential may use Cubicle's commands API, read once per account revision.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Cubicle } from "@cubicle-hq/sdk";
import { canExec } from "../src/server/api.ts";
import { emptyAccount } from "../src/server/store.ts";
import { type FakeConnection, fakeCubicle } from "./fake-cubicle.ts";

const org = "acme";

const signInWithoutExec = ["boxes:read", "boxes:write", "boxes:connect", "boxes:delete"];

let cubicle: Awaited<ReturnType<typeof fakeCubicle>> | undefined;

afterEach(() => cubicle?.close());

type FakeKey = { permissions?: string[]; orgKeyScope?: "read" | "write" };

/** A client of a fake Cubicle whose key is a sign-in with `permissions`, or an org API key of `orgKeyScope`. */
async function clientFor({ permissions = [], orgKeyScope }: FakeKey) {
	const connection: FakeConnection = { id: "connection-1", applicationId: "pi-roam", org: { name: org }, permissions };
	cubicle = await fakeCubicle({ connection, orgKeyScope });

	return { client: new Cubicle({ apiKey: cubicle.apiKey, apiUrl: cubicle.url, org }), connection };
}

test("given a write org API key, canExec reads true", async () => {
	const { client } = await clientFor({ orgKeyScope: "write" });
	const orgKeyAccount = { ...emptyAccount(), apiKeyToken: "vault-token-of-a-write-org-key", revision: 1 };

	assert.equal(await canExec(client, orgKeyAccount), true);
});

test("given a read org API key, canExec reads false", async () => {
	const { client } = await clientFor({ orgKeyScope: "read" });
	const orgKeyAccount = { ...emptyAccount(), apiKeyToken: "vault-token-of-a-read-org-key", revision: 1 };

	assert.equal(await canExec(client, orgKeyAccount), false);
});

test("given a sign-in without boxes:exec, canExec reads false until a reconnect moves the account's revision", async () => {
	const { client, connection } = await clientFor({ permissions: [...signInWithoutExec] });
	const signedIn = { ...emptyAccount(), apiKeyToken: "vault-token-of-a-sign-in", revision: 1 };

	assert.equal(await canExec(client, signedIn), false);

	connection.permissions.push("boxes:exec");
	assert.equal(await canExec(client, signedIn), false, "the same revision keeps its first answer");

	const reconnected = { ...signedIn, revision: 2 };
	assert.equal(await canExec(client, reconnected), true);
});

// The sign-in's permissions: it never asks for boxes:exec, which Cubicle refuses, and a grant without deletion asks to reconnect.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Cubicle } from "@cubicle-hq/sdk";
import { beginApproval, gatewayFor, missingPermissionsProblem } from "../src/server/managed.ts";
import { type FakeConnection, fakeCubicle, fakeGatewayKey } from "./fake-cubicle.ts";

const org = "acme";

const connectionId = "connection-1";

const grantAt761511e = ["boxes:read", "boxes:write", "boxes:connect", "environments:read", "environments:use"];

const fakeGatewayHost = "ssh.cubicle.sh";

const deletion = ["boxes:delete"] as const;

let cubicle: Awaited<ReturnType<typeof fakeCubicle>> | undefined;

afterEach(() => cubicle?.close());

function signIn({ permissions }: { permissions: string[] }): FakeConnection {
	return { id: connectionId, applicationId: "pi-roam", org: { name: org }, permissions };
}

async function gatewayForGrant({ permissions }: { permissions: string[] }) {
	cubicle = await fakeCubicle({ connection: signIn({ permissions }) });

	return gatewayFor(new Cubicle({ apiKey: cubicle.apiKey, apiUrl: cubicle.url, org }), connectionId, org);
}

test("given a person's sign-in with Environments, it asks for boxes:delete and never boxes:exec, and Cubicle starts it", async () => {
	cubicle = await fakeCubicle({ connection: signIn({ permissions: [] }) });

	const allowEnvironments = true;
	const approval = await beginApproval(cubicle.url, allowEnvironments);

	const signInScope = ["boxes:read", "boxes:write", "boxes:connect", "boxes:delete"];
	const environmentsScope = ["environments:read", "environments:use"];
	const userCodeTheFakeStarts = "ABCD-1234";
	assert.deepEqual(cubicle.deviceScopes, [[...signInScope, ...environmentsScope]]);
	assert.equal(approval.userCode, userCodeTheFakeStarts);
});

test("given the grant 761511e asked for, gatewayFor still returns the gateway and names only deletion as missing", async () => {
	const gateway = await gatewayForGrant({ permissions: grantAt761511e });

	assert.deepEqual(gateway, { host: fakeGatewayHost, publicKey: fakeGatewayKey, missing: deletion });
});

test("given a grant with deletion but no boxes:exec, gatewayFor names nothing missing", async () => {
	const gateway = await gatewayForGrant({ permissions: [...grantAt761511e, ...deletion] });

	assert.deepEqual(gateway, { host: fakeGatewayHost, publicKey: fakeGatewayKey, missing: [] });
});

test("given deletion missing, the account problem asks to reconnect and names boxes:delete", () => {
	assert.deepEqual(missingPermissionsProblem(deletion), {
		message: { namespace: "cubicle.boxes", key: "reconnectForPermissions", params: ["boxes:delete"] },
		details: "boxes:delete",
	});
});

test("given nothing missing, there is no account problem", () => {
	assert.equal(missingPermissionsProblem([]), null);
});

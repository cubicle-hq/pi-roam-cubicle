// GitHub App tokens for a project's git: the App's JWT, the token request scoped to one repo, and the hand-off to a Box.

import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { afterEach, test } from "node:test";
import { Cubicle } from "@cubicle-hq/sdk";
import { int, obj, str } from "@earendil-works/pi-roam/v1";
import { appJwt, pemOf, repoToken } from "../src/server/github.ts";
import { handToken } from "../src/server/on-box.ts";
import { commandsRunner } from "../src/server/runner.ts";
import { fits } from "../src/shared/fits.ts";
import { fakeCubicle } from "./fake-cubicle.ts";
import { fakeGithub } from "./fake-github.ts";

/** A JWT's claims. */
const Claims = obj({ iat: int(), exp: int(), iss: str() }, { open: true });

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

const appKey = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

const app = { appId: "1234567", installationId: "89012345", privateKey: appKey };

const tokenFromGithub = "ghs_token_for_hello_world";

const connection = { id: "connection-1", applicationId: "pi-roam", org: { name: "acme" }, permissions: ["boxes:exec"] };

const opened: { close(): Promise<void> }[] = [];

afterEach(async () => {
	await Promise.all(opened.splice(0).map((server) => server.close()));
	delete process.env.GITHUB_API_URL;
});

/** The JWT's claims, once its signature checks out with the App's public key. */
function verifiedClaims(jwt: string) {
	const [header = "", claims = "", signature = ""] = jwt.split(".");
	const verify = createVerify("RSA-SHA256").update(`${header}.${claims}`);
	assert.ok(verify.verify(publicKey, signature, "base64url"), "the App's public key verifies the JWT");

	const parsed: unknown = JSON.parse(Buffer.from(claims, "base64url").toString());
	assert.ok(fits(Claims, parsed), "the JWT's claims are an object");

	return parsed;
}

test("given the App's key at noon, the JWT names the App, was issued a minute before noon and expires 9 minutes after", () => {
	const noonMs = Date.parse("2026-12-25T12:00:00Z");
	const minuteBeforeNoon = Date.parse("2026-12-25T11:59:00Z") / 1000;
	const nineMinutesAfterNoon = Date.parse("2026-12-25T12:09:00Z") / 1000;
	const claims = { iat: minuteBeforeNoon, exp: nineMinutesAfterNoon, iss: app.appId };
	assert.deepEqual(verifiedClaims(appJwt(app, noonMs)), claims);
});

test("given a key pasted on one line, pemOf gives it back with the line breaks a key needs", () => {
	const pastedOnOneLine = appKey.replaceAll("\n", " ");

	assert.equal(pemOf(pastedOnOneLine), appKey);
});

test("given octocat/Hello-World, the token request goes to the App's installation and asks to push only Hello-World", async () => {
	const github = await fakeGithub({ token: tokenFromGithub });
	opened.push(github);
	process.env.GITHUB_API_URL = github.url;

	assert.equal(await repoToken(app, "octocat/Hello-World"), tokenFromGithub);
	const [request] = github.requests;
	assert.equal(request?.path, `POST /app/installations/${app.installationId}/access_tokens`);
	assert.deepEqual(request?.body, { repositories: ["Hello-World"], permissions: { contents: "write" } });
	assert.equal(verifiedClaims(request?.authorization.replace("Bearer ", "") ?? "").iss, app.appId);
});

test("given a token, the Box gets it at /run/cubicle-pi/git-token, and git's helper is set up as root without it", async () => {
	const boxId = "11111111-1111-4111-8111-111111111111";

	const fake = await fakeCubicle({
		connection,
		boxes: [{ id: boxId, name: "chat", size: "small", state: "running" }],
	});

	opened.push(fake);
	const client = new Cubicle({ apiUrl: fake.url, apiKey: fake.apiKey, org: connection.org.name });

	await handToken(commandsRunner(client), boxId, tokenFromGithub);

	assert.deepEqual([...fake.files], [[`${boxId}:/run/cubicle-pi/git-token`, tokenFromGithub]]);
	const [helperSetup] = fake.commands;
	assert.deepEqual(helperSetup?.slice(0, 2), ["sudo", "sh"]);
	assert.ok(!helperSetup?.join(" ").includes(tokenFromGithub), "the command's argv holds no token");
});

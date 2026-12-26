// Reading a branch head with `git ls-remote` on the Pi: from a local bare repo, and with a GitHub App token that git
// gets in its environment, never in argv.

import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { branchHead } from "../src/server/github.ts";
import { bareRepo, firstCommit } from "./git-repo.ts";

const helloWorld = "octocat/Hello-World";

const tokenFromGithub = "ghs_token_for_hello_world";

// "x-access-token:ghs_token_for_hello_world", base64-encoded.
const basicHeader = "Authorization: Basic eC1hY2Nlc3MtdG9rZW46Z2hzX3Rva2VuX2Zvcl9oZWxsb193b3JsZA==";

const pathBefore = process.env.PATH;

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
	await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
	process.env.PATH = pathBefore;
	delete process.env.GITHUB_GIT_URL;
	delete process.env.GIT_RECORD;
});

/** Points `GITHUB_GIT_URL` at a folder holding Hello World as a bare repo with `firstCommit` on master. */
async function helloWorldRepo() {
	const { url, remove } = await bareRepo(helloWorld);
	cleanups.push(remove);
	process.env.GITHUB_GIT_URL = url;
}

test("given master at the repo's first commit, the head of master and of the default branch is that commit", async () => {
	await helloWorldRepo();

	const master = await branchHead({ repo: helloWorld, branch: "master" });
	const defaultHead = await branchHead({ repo: helloWorld, branch: "" });

	assert.deepEqual({ master, defaultHead }, { master: firstCommit, defaultHead: firstCommit });
});

test("given a branch the repo doesn't have, reading its head throws, naming the repo", async () => {
	await helloWorldRepo();

	await assert.rejects(
		branchHead({ repo: helloWorld, branch: "missing" }),
		/^Error: GitHub gave no head for octocat\/Hello-World: no refs\/heads\/missing$/,
	);
});

test("given a token, git gets it as a Basic header in its environment, not in argv, and can't prompt", async () => {
	const bin = await mkdtemp(join(tmpdir(), "cubicle-fake-git-"));
	cleanups.push(() => rm(bin, { recursive: true, force: true }));
	const record = join(bin, "record");

	// A stand-in git that keeps what it was given and answers as ls-remote does.
	const fakeGit = `#!/bin/sh
{ echo "argv=$*"; echo "prompt=$GIT_TERMINAL_PROMPT"; echo "header=$GIT_CONFIG_VALUE_0"; } > "$GIT_RECORD"
printf '%s\\trefs/heads/master\\n' ${firstCommit}
`;

	await writeFile(join(bin, "git"), fakeGit);
	await chmod(join(bin, "git"), 0o755);
	Object.assign(process.env, { PATH: `${bin}:${pathBefore}`, GIT_RECORD: record });

	const head = await branchHead({ repo: helloWorld, branch: "master" }, tokenFromGithub);

	assert.equal(head, firstCommit);
	assert.deepEqual((await readFile(record, "utf8")).split("\n"), [
		"argv=ls-remote https://github.com/octocat/Hello-World.git refs/heads/master",
		"prompt=0",
		`header=${basicHeader}`,
		"",
	]);
});

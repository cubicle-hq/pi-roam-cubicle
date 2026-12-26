// Live git with a GitHub App: a build clones a private repo, and a Box from its snapshot fetches and pushes with the
// token in /run only. Needs CUBICLE_LIVE_GITHUB_APP, JSON { appId, installationId, repo, privateKey }.

import assert from "node:assert/strict";
import { test } from "node:test";
import { obj, str } from "@earendil-works/pi-roam/v1";
import type { ProjectBuild } from "../../src/contract.ts";
import { repoToken } from "../../src/server/github.ts";
import { gitTokenPath, handToken, run } from "../../src/server/on-box.ts";
import { buildProject } from "../../src/server/project.ts";
import { fits } from "../../src/shared/fits.ts";
import { cubicle, liveLabels as labels, liveRun, runner } from "./live.ts";

const appJson = process.env.CUBICLE_LIVE_GITHUB_APP;

/** The App's fields in CUBICLE_LIVE_GITHUB_APP. */
const GithubApp = obj({ appId: str(), installationId: str(), repo: str(), privateKey: str() }, { open: true });

const needsApp = { skip: appJson ? false : "set CUBICLE_LIVE_GITHUB_APP to a GitHub App installed on a private repo" };

test(
	"given a private repo's GitHub App, the build clones it and its snapshot's Box pushes, with no token outside /run",
	needsApp,
	async () => {
		const app: unknown = JSON.parse(appJson ?? "{}");
		assert.ok(fits(GithubApp, app), "CUBICLE_LIVE_GITHUB_APP holds the App's fields, as this file's header says");

		const token = await repoToken(app, app.repo);
		const project = { repo: app.repo, branch: "", size: "small", image: "debian-cloud" } as const;
		const build: ProjectBuild = { phase: "making", id: liveRun, builder: "", snapshot: "", log: "" };
		const saved = { build, snapshot: "" };

		const save = async (next: ProjectBuild, newSnapshot = saved.snapshot) => {
			Object.assign(saved, { build: next, snapshot: newSnapshot });
		};

		const prepare = (builderId: string) => handToken(runner, builderId, token);

		// live.ts deletes this run's Boxes and snapshots when the file ends.
		const job = { build, snapshot: "", save, labels, name: liveRun, prepare };
		await buildProject({ client: cubicle, runner, project, ...job });
		assert.equal(saved.build.phase, "ready", saved.build.log);
		const box = await (await cubicle.boxes.create({ snapshotId: saved.snapshot, size: "small", labels })).info();
		await handToken(runner, box.id, token);

		const pushProbe = `HEAD:refs/heads/${liveRun}`;
		const git = ["sh", "-c", `cd /home/cubicle/repo && git fetch && git push --dry-run origin ${pushProbe}`];
		assert.equal((await run(runner, box.id, git, 120)).exitCode, 0, "fetch and push --dry-run authenticate");
		const outsideRun = ["proc", "sys", "dev", "run"].map((folder) => `--exclude-dir=${folder}`);
		// -s and -D skip: unreadable files and FIFOs say nothing, so only a file holding the token prints.
		const grep = ["sudo", "grep", "-rlsF", "-D", "skip", "-f", gitTokenPath, ...outsideRun, "/"];
		assert.equal((await run(runner, box.id, grep, 600)).log, "", "no file outside /run holds the token");
	},
);

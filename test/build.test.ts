// The project build: a builder Box clones and sets up the repo, its disk becomes the snapshot, and the builder goes.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Cubicle } from "@cubicle-hq/sdk";
import type { ProjectBuild } from "../src/contract.ts";
import { snapshotQuota } from "../src/server/api.ts";
import { branchHead } from "../src/server/github.ts";
import { type BuildJob, buildProject, checkBranch } from "../src/server/project.ts";
import { commandsRunner } from "../src/server/runner.ts";
import { type FakeBox, type FakeSnapshot, fakeCubicle, setupUnit } from "./fake-cubicle.ts";
import { bareRepo, firstCommit } from "./git-repo.ts";

const org = "acme";

const connection = { id: "connection-1", applicationId: "pi-roam", org: { name: org }, permissions: ["boxes:exec"] };

const helloWorld = { repo: "octocat/Hello-World", branch: "master", size: "small", image: "debian-cloud" } as const;

const snapshotName = "pi-roam-hello-world";

const buildId = "build-1";

const notBuilt: ProjectBuild = { phase: "idle", id: "", builder: "", snapshot: "", log: "" };

// Polls and retries every 10 ms, so a refused delete doesn't wait the build's 4 s.
const fastMs = 10;

/** A builder the build made before a restart; its ID is a UUID, since the SDK reads any other as a Box name. */
const runningBuilder = (): FakeBox => ({
	id: "11111111-1111-4111-8111-111111111111",
	name: "builder",
	size: "small",
	state: "running",
});

const previous: FakeSnapshot = { id: "snapshot-before", name: snapshotName, includeMemory: false };

const masterHead = "7fd1a60b01f91b314f59955a4e4d4e80d8edf11d";

const olderHead = "553c2077f0edc3d5dc5d17262f6aa498e69d6f8e";

/** The top of the setup script, which clones Hello World at master. */
const clonesHelloWorldAtMaster = /set -- 'octocat\/Hello-World' 'master'\n/;

let cubicle: Awaited<ReturnType<typeof fakeCubicle>> | undefined;

let removeRepo: (() => Promise<void>) | undefined;

afterEach(async () => {
	await cubicle?.close();
	await removeRepo?.();
	delete process.env.GITHUB_GIT_URL;
});

type FakeSetup = Omit<Parameters<typeof fakeCubicle>[0], "connection">;

type BuildSetup = { build: ProjectBuild; snapshot?: string; setup?: ReturnType<typeof setupUnit> } & FakeSetup &
	Pick<BuildJob, "prepare">;

/** Runs Hello World's `build` against a fake holding the rest of the setup; returns the fake and what was saved. */
async function built({ build, snapshot = "", prepare, setup = setupUnit(), ...fake }: BuildSetup) {
	cubicle = await fakeCubicle({ connection, stdoutOf: setup.stdoutOf, ...fake });
	const client = new Cubicle({ apiUrl: cubicle.url, apiKey: cubicle.apiKey, org, pollIntervalMs: fastMs });
	const saved = { build, snapshot };

	const save = async (next: ProjectBuild, newSnapshot = saved.snapshot) => {
		Object.assign(saved, { build: next, snapshot: newSnapshot });
	};

	const project = helloWorld;
	const sameForEveryBuild = { labels: {}, name: snapshotName, runner: commandsRunner(client), pollMs: fastMs };
	await buildProject({ client, project, build, snapshot, save, prepare, ...sameForEveryBuild, retryMs: fastMs });

	return { fake: cubicle, saved, setup };
}

test("given a new build whose builder delete is refused twice while uploading, it ends ready on a new disk-only snapshot with the builder and old snapshot gone", async () => {
	const { fake, saved, setup } = await built({
		build: { ...notBuilt, phase: "making", id: buildId },
		snapshot: previous.id,
		snapshots: [previous],
		deletesRefusedWhileUploading: 2,
	});

	assert.equal(fake.made.length, 1);
	assert.match(setup.starts[0]?.join(" ") ?? "", clonesHelloWorldAtMaster);
	assert.deepEqual(fake.boxes, []);
	assert.deepEqual(fake.snapshots, [{ id: saved.snapshot, name: snapshotName, includeMemory: false }]);
	assert.equal(saved.build.phase, "ready");
});

test("given a build cut off after setup, the rerun makes no Box, runs nothing and snapshots the same builder", async () => {
	const builder = runningBuilder();
	const cutOffAfterSetup: ProjectBuild = { ...notBuilt, phase: "snapshotting", id: buildId, builder: builder.id };
	const { fake, saved } = await built({ build: cutOffAfterSetup, boxes: [builder] });

	assert.deepEqual({ made: fake.made, commands: fake.commands }, { made: [], commands: [] });
	assert.deepEqual(fake.boxes, []);
	assert.deepEqual(fake.snapshots, [{ id: saved.snapshot, name: snapshotName, includeMemory: false }]);
	assert.equal(saved.build.phase, "ready");
});

test("given a prepare step, such as the git token's hand-off, it readies the builder before the clone runs", async () => {
	const prepared: { builder: string; commandsBefore?: number }[] = [];
	const prepare = async (builder: string) => void prepared.push({ builder, commandsBefore: cubicle?.commands.length });
	const { fake, setup } = await built({ build: { ...notBuilt, phase: "making", id: buildId }, prepare });

	assert.deepEqual(prepared, [{ builder: fake.made[0]?.id, commandsBefore: 0 }]);
	assert.equal(setup.starts.length, 1);
});

test("given a build whose setup passes, the builder installs the resume unit before its snapshot", async () => {
	const { fake, saved } = await built({ build: { ...notBuilt, phase: "making", id: buildId } });

	const resumeInstall = fake.commands.find((argv) => argv.join(" ").includes("cubicle-pi-resume"));
	assert.match(resumeInstall?.join(" ") ?? "", /systemctl enable cubicle-pi-resume\.service/);
	assert.match(resumeInstall?.join(" ") ?? "", /ExecStart=\/home\/cubicle\/repo\/\.agents\/resume/);
	assert.equal(saved.build.phase, "ready");
});

test("given a repo with .amp/services.yaml, the builder enables its services and the log names what was skipped", async () => {
	const servicesFile = "services:\n  web:\n    command: npm run dev\n    review: false\n";
	const setup = setupUnit();
	const stdoutOf = (argv: string[]) => (argv.join(" ").includes("|| cat ") ? servicesFile : setup.stdoutOf(argv));
	const { fake, saved } = await built({ build: { ...notBuilt, phase: "making", id: buildId }, stdoutOf });

	const servicesInstall = fake.commands.at(-1)?.join(" ") ?? "";
	assert.match(servicesInstall, /systemctl enable \$units/);
	assert.match(servicesInstall, /ExecStart=\/etc\/cubicle-pi\/svc\/web\.sh/);
	assert.match(saved.build.log, /Services from \.amp\/services\.yaml: web\.\nSkipped web: review\.\n$/);
});

test("given .agents/setup exits 1, the build ends Setup failed with its log, the builder gone and the previous snapshot kept", async () => {
	const setupOutput = "npm ERR! missing script: setup\n";

	const { fake, saved } = await built({
		build: { ...notBuilt, phase: "making", id: buildId },
		snapshot: previous.id,
		snapshots: [previous],
		setup: setupUnit({ exitStatus: 1, log: setupOutput }),
	});

	assert.equal(saved.build.phase, "setupFailed");
	assert.equal(saved.build.log, `${setupOutput}Setup exited with code 1.`);
	assert.equal(saved.snapshot, previous.id);
	assert.deepEqual(fake.snapshots, [previous]);
	assert.deepEqual(fake.boxes, []);
});

test("given Cubicle refuses to delete the replaced snapshot, the build stays ready on its new snapshot and its log names the one left", async () => {
	const { fake, saved } = await built({
		build: { ...notBuilt, phase: "making", id: buildId },
		snapshot: previous.id,
		snapshots: [previous],
		refuseSnapshotDeletes: true,
	});

	assert.equal(saved.build.phase, "ready");
	assert.notEqual(saved.snapshot, previous.id);
	assert.match(saved.build.log, /The replaced snapshot snapshot-before is left: snapshot is busy$/);
	assert.deepEqual(
		fake.snapshots.map(({ id }) => id),
		[previous.id, saved.snapshot],
	);
});

test("given a clone of master, the build records master's head as the commit it cloned", async () => {
	const setup = setupUnit({ head: masterHead });
	const { saved } = await built({ build: { ...notBuilt, phase: "making", id: buildId }, setup });

	assert.equal(saved.build.head, masterHead);
});

test("given a rerun that finds the setup unit started before a restart, it reads that unit's journal and starts no second setup", async () => {
	const setupOutput = "installed 12 packages\n";
	const setup = setupUnit({ startedBefore: true, log: setupOutput });
	const builder = runningBuilder();
	const cutOffInSetup: ProjectBuild = { ...notBuilt, phase: "setup", id: buildId, builder: builder.id };
	const { saved } = await built({ build: cutOffInSetup, boxes: [builder], setup });

	assert.deepEqual(setup.starts, []);
	assert.equal(saved.build.log, setupOutput);
	assert.equal(saved.build.phase, "ready");
});

test("given a setup still running after two reads, the build takes no snapshot until it ends", async () => {
	const setup = setupUnit({ running: true });
	const building = built({ build: { ...notBuilt, phase: "making", id: buildId }, setup });
	await setup.readTwiceRunning;

	assert.deepEqual(cubicle?.snapshots, []);
	setup.end();
	assert.equal((await building).saved.build.phase, "ready");
});

/** Check branch for Hello World at master against a local repo where master points at `firstCommit`. */
async function checkedAgainst({ lastBuildHead }: { lastBuildHead: string }) {
	const repo = await bareRepo(helloWorld.repo);
	removeRepo = repo.remove;
	process.env.GITHUB_GIT_URL = repo.url;
	const lastBuild: ProjectBuild = { ...notBuilt, phase: "ready", id: buildId, head: lastBuildHead };
	let buildsStarted = 0;

	const start = async () => {
		buildsStarted++;
	};

	const { moved } = await checkBranch({ build: lastBuild, readHead: () => branchHead(helloWorld), start });

	return { moved, buildsStarted };
}

test("given master still at the head the last build cloned, Check branch starts no build", async () => {
	assert.deepEqual(await checkedAgainst({ lastBuildHead: firstCommit }), { moved: false, buildsStarted: 0 });
});

test("given master moved past the head the last build cloned, Check branch starts one build", async () => {
	assert.deepEqual(await checkedAgainst({ lastBuildHead: olderHead }), { moved: true, buildsStarted: 1 });
});

test("given 3 slots held by two project snapshots and one taken from a Box, the quota counts 3 of 3 and names the Box", async () => {
	const orgSnapshotLimit = 3;
	const thisProjects: FakeSnapshot = { id: "snapshot-this", name: "pi-roam-project-a", includeMemory: false };
	const otherProjects: FakeSnapshot = { id: "snapshot-other", name: "pi-roam-project-b", includeMemory: false };
	const workbench = { id: "22222222-2222-4222-8222-222222222222", name: "workbench" };

	const beforeChange: FakeSnapshot = {
		id: "snapshot-mine",
		name: "before-change",
		includeMemory: true,
		box: workbench,
	};

	const snapshots = [thisProjects, otherProjects, beforeChange];
	cubicle = await fakeCubicle({ connection, snapshots, snapshotLimit: orgSnapshotLimit });
	const client = new Cubicle({ apiUrl: cubicle.url, apiKey: cubicle.apiKey, org });

	assert.deepEqual(await snapshotQuota(client, org), {
		max: orgSnapshotLimit,
		holders: [
			{ id: "snapshot-this", name: "pi-roam-project-a", box: "", boxId: "", project: true },
			{ id: "snapshot-other", name: "pi-roam-project-b", box: "", boxId: "", project: true },
			{ id: "snapshot-mine", name: "before-change", box: "workbench", boxId: workbench.id, project: false },
		],
	});
});

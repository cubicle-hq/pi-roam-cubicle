// Live project build: octocat/Hello-World gives a disk-only snapshot, and the builder Box is gone. Check branch, reading
// GitHub without a token, rebuilds once the project's branch points at another commit. A later build whose
// .agents/setup exits 1 ends Setup failed and keeps the last snapshot. The quota names each snapshot holding a slot.
// Setup runs in its own unit on the builder, and the build log is that unit's journal. A stand-in plugin's setup step
// runs there too, and its cleanup path is gone from the snapshot.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Cubicle } from "@cubicle-hq/sdk";
import type { ProjectBuild } from "../../src/contract.ts";
import { snapshotQuota } from "../../src/server/api.ts";
import { branchHead } from "../../src/server/github.ts";
import { buildProject, checkBranch } from "../../src/server/project.ts";
import { type BoxRunner, commandsRunner } from "../../src/server/runner.ts";
import { cubicle, liveLabels as labels, liveBoxes, liveKey, liveRun, liveSnapshots, runner } from "./live.ts";

const helloWorld = { repo: "octocat/Hello-World", branch: "master", size: "small", image: "debian-cloud" } as const;

/** A build starting at `id` with jobs run by `jobRunner`, and what it saves: its phase and the snapshot chat Boxes use. */
function newBuild({ id, snapshot, jobRunner = runner }: { id: string; snapshot: string; jobRunner?: BoxRunner }) {
	const build: ProjectBuild = { phase: "making", id, builder: "", snapshot: "", log: "" };
	const saved = { build, snapshot };

	const save = async (next: ProjectBuild, newSnapshot = saved.snapshot) => {
		Object.assign(saved, { build: next, snapshot: newSnapshot });
	};

	return { build, snapshot, saved, save, runner: jobRunner };
}

const standInFolder = "/home/cubicle/.standin";

/** A stand-in plugin's step that installs a tool and writes an identity no copy may carry, which is its cleanup path. */
const standIn = {
	setupSteps: [
		{
			title: "Stand-in",
			steps: [
				{ name: "install", script: `mkdir -p ${standInFolder}; touch ${standInFolder}/tool ${standInFolder}/id` },
			],
		},
	],
	cleanupPaths: [{ title: "Stand-in", paths: [`${standInFolder}/id`] }],
};

// Hello World has no .agents/setup, so this one, written after the clone, stands in for a repo whose setup fails.
const failingSetup = `mkdir -p .agents && printf '#!/bin/sh\\necho "setup fails on purpose"\\nexit 1\\n' > .agents/setup
if [ -e .agents/setup ]`;

/** A second live client whose commands get `failingSetup` in the build's clone script; every other call is unchanged. */
const failingClient = new Cubicle(liveKey);

const exec = failingClient.boxes.exec.bind(failingClient.boxes);

failingClient.boxes.exec = (box, argv, options) =>
	exec(
		box,
		argv.map((arg) => arg.replace("if [ -e .agents/setup ]", failingSetup)),
		options,
	);

const failingRunner = commandsRunner(failingClient);

// The last ready build, which Check branch compares with and the failing build must keep.
let ready = newBuild({ id: "", snapshot: "" }).saved;

test("given octocat/Hello-World, a build ends ready with this run's snapshot, disk only, no builder left, and holding a slot", async () => {
	// The xapids org's pay-as-you-go plan keeps 3 snapshots.
	const xapidsSnapshotLimit = 3;
	const { saved, ...job } = newBuild({ id: liveRun, snapshot: "" });

	// live.ts deletes this run's Boxes and snapshots when the file ends.
	await buildProject({ client: cubicle, project: helloWorld, ...job, ...standIn, labels, name: liveRun });
	const snapshots = await liveSnapshots();
	ready = saved;

	assert.equal(saved.build.phase, "ready", saved.build.log);
	// The journal keeps the clone's stderr and the script's stdout in the order they were printed.
	assert.match(saved.build.log, /Cloning into '\/home\/cubicle\/repo'\.\.\.\nHead: \w+\n/);
	assert.deepEqual(
		snapshots.map(({ id, memorySaved }) => ({ id, memorySaved })),
		[{ id: saved.snapshot, memorySaved: false }],
	);
	assert.deepEqual(await liveBoxes(), []);
	const quota = await snapshotQuota(cubicle, "");
	assert.equal(quota.max, xapidsSnapshotLimit);
	assert.ok(quota.holders.some(({ id, name }) => id === saved.snapshot && name === liveRun));
});

test("given the stand-in's step and cleanup path, a Box from the ready snapshot has the step's tool and not the path", async (t) => {
	const box = await cubicle.boxes.create({ size: "small", snapshotId: ready.snapshot, labels });
	const listed = await runner.run(box.id, { argv: ["ls", standInFolder], timeoutSeconds: 30 });
	await cubicle.boxes.delete(box.id);
	t.diagnostic(`ls ${standInFolder}: ${JSON.stringify(listed.stdout)}`);

	const onlyTheStepsTool = "tool\n";
	assert.equal(listed.stdout, onlyTheStepsTool);
	assert.match(
		ready.build.log,
		/Setup step install from Stand-in\.\n[\s\S]*Removed Stand-in's cleanup paths: \/home\/cubicle\/\.standin\/id\.\n/,
	);
});

test("given a build of master, Check branch starts none until the project's branch is test, then rebuilds from test", async () => {
	const testBranch = { ...helloWorld, branch: "test" };
	const testHead = "b3cbd5bbd7e81436d2eee04537ea2b4c0cad4cdf";
	const rebuild = newBuild({ id: `${liveRun}-rebuild`, snapshot: ready.snapshot });
	const start = () => buildProject({ client: cubicle, project: testBranch, ...rebuild, labels, name: liveRun });

	const onMaster = await checkBranch({ build: ready.build, readHead: () => branchHead(helloWorld), start });
	const onTest = await checkBranch({ build: ready.build, readHead: () => branchHead(testBranch), start });

	assert.deepEqual({ onMaster, onTest }, { onMaster: { moved: false }, onTest: { moved: true } });
	assert.equal(rebuild.saved.build.phase, "ready", rebuild.saved.build.log);
	assert.equal(rebuild.saved.build.head, testHead);
	assert.deepEqual(
		(await liveSnapshots()).map(({ id }) => id),
		[rebuild.saved.snapshot],
	);
	ready = rebuild.saved;
});

test("given a ready build, a build whose .agents/setup exits 1 ends Setup failed with its log and keeps the ready snapshot", async () => {
	const { saved, ...job } = newBuild({ id: `${liveRun}-failing`, snapshot: ready.snapshot, jobRunner: failingRunner });

	await buildProject({ client: failingClient, project: helloWorld, ...job, labels, name: liveRun });

	assert.equal(saved.build.phase, "setupFailed", saved.build.log);
	// The log holds the unit's journal (the commit cloned, then the setup's line), then why the build stopped.
	assert.match(saved.build.log, /Head: \w+\nsetup fails on purpose\n[\s\S]*Setup exited with code 1\.$/);
	assert.equal(saved.snapshot, ready.snapshot);
	assert.deepEqual(
		(await liveSnapshots()).map(({ id }) => id),
		[ready.snapshot],
	);
	assert.deepEqual(await liveBoxes(), []);
});

// Page tests for the Box-per-chat project's Settings part, on Pi Roam's page stand-ins.

import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import {
	type BoxOptions,
	CubicleProject,
	type PluginHosts,
	ProjectChange,
	type ProjectSettings,
	type SnapshotQuota,
} from "../src/contract.ts";
import { fits } from "../src/shared/fits.ts";
import { PROJECT_READ, ProjectSettingsPart } from "../src/web/project-settings.tsx";

const pi = ids.workspace("pi");

const project = ids.thing("project", CubicleProject);

const helloWorldRepo = "octocat/Hello-World";

const helloWorldBranch = "master";

const perChatSwitch = { name: /Give each chat its own Box/ };

const editorTicks = ["read", "edit"];

const viewerTicks = ["read"];

const newProject: ProjectSettings = {
	repo: "",
	branch: "",
	size: "default",
	image: "debian-cloud",
	perChat: false,
	environment: "",
	variables: [],
	egress: [],
	githubAppId: "",
	githubInstallation: "",
	githubKey: "",
	snapshot: "",
	build: { phase: "idle", id: "", builder: "", snapshot: "", log: "" },
};

let page: PageStandIns | undefined;

afterEach(() => page?.close(context));

type Opened = {
	settings: ProjectSettings;
	ticks: string[];
	branchMoved?: boolean;
	quota?: SnapshotQuota;
	boxOptions?: BoxOptions;
	pluginHosts?: PluginHosts;
};

const noSnapshotsOfThree: SnapshotQuota = { max: 3, holders: [] };

/** What Cubicle lists: a small size and the Debian server image. */
const smallAndDebianServer: BoxOptions = {
	sizes: [{ id: "small", vcpus: 2, memoryMiB: 4096, diskGiB: 40, allowed: true }],
	images: [{ id: "debian-cloud", name: "Debian server", available: true }],
};

/** The page with the project in Pi, held with `ticks`; every `change` is taken and applied to `settings`. */
async function opened({
	settings,
	ticks,
	branchMoved = true,
	quota = noSnapshotsOfThree,
	boxOptions = smallAndDebianServer,
	pluginHosts = [],
}: Opened) {
	const value = standInValue(settings);
	page = await pageStandIns(
		{
			builtIns: ["things", "transcript", "mentions", "preferences"],
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Pi",
				things: [{ thing: project, kind: CubicleProject.name, name: "Project", ticks }],
			},
			serve: [
				standIn(CubicleProject, ({ self }) => ({
					settings: () => value.watch(self),
					change: async (change: ProjectChange) => {
						value.set({ ...value.value, ...change });

						return null;
					},
					build: async () => null,
					checkBranch: async () => ({ moved: branchMoved }),
					snapshotQuota: async () => quota,
					boxOptions: async () => boxOptions,
					pluginHosts: async () => pluginHosts,
					setGithubKey: async () => null,
				})),
			],
		},
		context,
	);
	page.render(<Settings />);

	return page;
}

/** The Settings part, held as its host holds it. */
function Settings() {
	const hold = useThing(CubicleProject, pi, project, PROJECT_READ);

	return hold.kind === "ready" ? (
		<ProjectSettingsPart
			held={hold.held}
			readOnly={false}
			kept={null}
			route={noRoute}
			thing={project}
			workspace={pi}
		/>
	) : null;
}

/** A part's route: none. */
const noRoute = { value: undefined, inner: [], go: () => {}, replace: () => {} };

/** The builds the page asked for. */
const buildsAsked = (on: PageStandIns) => on.log.calls.filter(({ method }) => method === "build").length;

/** The changes the page sent, in order. */
const changesSent = (on: PageStandIns) =>
	on.log.calls.flatMap(({ method, args }) => (method === "change" && fits(ProjectChange, args) ? [args] : []));

it("given an editor, typing a repo and a branch saves each field alone as it is left", async () => {
	const on = await opened({ settings: newProject, ticks: editorTicks });
	const repo = await on.screen.findByRole("textbox", { name: "Repository" });
	await on.user.type(repo, helloWorldRepo);
	await on.user.type(on.screen.getByRole("textbox", { name: "Branch" }), `${helloWorldBranch}{Enter}`);

	await waitFor(() => assert.deepEqual(changesSent(on), [{ repo: helloWorldRepo }, { branch: helloWorldBranch }]));
});

it("given an editor, typing two NAME=value lines and leaving the field saves both variables", async () => {
	const on = await opened({ settings: newProject, ticks: editorTicks });
	const variablesField = await on.screen.findByRole("textbox", { name: "Variables" });
	await on.user.type(variablesField, "NODE_ENV=development{Enter}GREETING=hello world");
	await on.user.tab();

	const variables = [
		{ name: "NODE_ENV", value: "development" },
		{ name: "GREETING", value: "hello world" },
	];

	await waitFor(() => assert.deepEqual(changesSent(on), [{ variables }]));
});

it("given an editor, a line without = names the line and saves nothing", async () => {
	const on = await opened({ settings: newProject, ticks: editorTicks });
	await on.user.type(await on.screen.findByRole("textbox", { name: "Variables" }), "GREETING");
	await on.user.tab();

	assert.ok(await on.screen.findByText(/"GREETING" isn't NAME=value/));
	assert.deepEqual(changesSent(on), []);
});

it("given a viewer and one added host, the allow-list shows the not-enforced banner, the 24 defaults and the added host", async () => {
	const addedHost = "api.example.com";
	const on = await opened({ settings: { ...newProject, egress: [addedHost] }, ticks: viewerTicks });

	assert.ok(await on.screen.findByText(/Not enforced yet: Cubicle has no egress rules/));
	const defaults = on.screen.getByRole("list", { name: "Allowed by default" });
	const defaultHostCount = 24;
	const firstDefaultHost = "registry.npmjs.org";
	const lastDefaultHost = "gitlab.com";
	assert.equal(defaults.querySelectorAll("li").length, defaultHostCount);
	assert.equal(defaults.firstElementChild?.textContent, firstDefaultHost);
	assert.equal(defaults.lastElementChild?.textContent, lastDefaultHost);
	assert.equal(on.screen.getByRole("list", { name: "Added for this project" }).textContent, addedHost);
});

it("given a plugin titled Factory that adds a host, the allow-list lists that host under Added by Factory", async () => {
	const factoryHost = "api.factory.ai";
	const pluginHosts = [{ title: "Factory", hosts: [factoryHost] }];
	const on = await opened({ settings: newProject, ticks: viewerTicks, pluginHosts });

	assert.equal((await on.screen.findByRole("list", { name: "Added by Factory" })).textContent, factoryHost);
});

it("given an editor, typing two hosts and leaving the field saves both as the project's additions", async () => {
	const on = await opened({ settings: newProject, ticks: editorTicks });
	const addedField = await on.screen.findByRole("textbox", { name: "Added for this project" });
	const apiHost = "api.example.com";
	const everyInternalHost = "*.internal.example.com";
	await on.user.type(addedField, `${apiHost}{Enter}${everyInternalHost}`);
	await on.user.tab();

	await waitFor(() => assert.deepEqual(changesSent(on), [{ egress: [apiHost, everyInternalHost] }]));
});

it("given an editor, a line that isn't a host name names the line and saves nothing", async () => {
	const on = await opened({ settings: newProject, ticks: editorTicks });
	const urlNotHost = "https://example.com";
	await on.user.type(await on.screen.findByRole("textbox", { name: "Added for this project" }), urlNotHost);
	await on.user.tab();

	assert.ok(await on.screen.findByText(/"https:\/\/example.com" isn't a lowercase host name/));
	assert.deepEqual(changesSent(on), []);
});

it("given Give each chat its own Box off, turning it on saves perChat true and shows it on", async () => {
	const on = await opened({ settings: newProject, ticks: editorTicks });
	await on.user.click(await on.screen.findByRole("switch", perChatSwitch));

	await waitFor(() => assert.deepEqual(changesSent(on), [{ perChat: true }]));
	await waitFor(() => assert.equal(on.screen.getByRole("switch", perChatSwitch).getAttribute("aria-checked"), "true"));
});

it("given a viewer, the page shows the repo and snapshot status with no field or switch to change", async () => {
	const helloWorld: ProjectSettings = { ...newProject, repo: helloWorldRepo, perChat: true };
	const on = await opened({ settings: helloWorld, ticks: viewerTicks });

	assert.ok(await on.screen.findByText(helloWorldRepo));
	assert.ok(on.screen.getByText("Not built yet"));
	assert.equal(on.screen.queryByRole("textbox"), null);
	await on.user.click(on.screen.getByRole("switch", perChatSwitch));
	assert.deepEqual(changesSent(on), []);
});

it("given an editor and a repo, choosing Build asks for one build", async () => {
	const helloWorld: ProjectSettings = { ...newProject, repo: helloWorldRepo };
	const on = await opened({ settings: helloWorld, ticks: editorTicks });
	await on.user.click(await on.screen.findByRole("button", { name: "Build" }));

	await waitFor(() => assert.equal(buildsAsked(on), 1));
});

it("given a build taking the snapshot, the status says so and Build is off", async () => {
	const snapshotting = { ...newProject.build, phase: "snapshotting" as const };

	const on = await opened({
		settings: { ...newProject, repo: helloWorldRepo, build: snapshotting },
		ticks: editorTicks,
	});

	assert.ok(await on.screen.findByText("Taking the snapshot…"));
	assert.ok(on.screen.getByRole("button", { name: "Build" }).hasAttribute("disabled"));
});

it("given an editor, pasting the App's key sends it to the vault alone and leaves the field empty", async () => {
	const appKey = "-----BEGIN PRIVATE KEY----- MIIEvQIBADANBg -----END PRIVATE KEY-----";
	const on = await opened({ settings: newProject, ticks: editorTicks });
	const keyField = await on.screen.findByLabelText("Private key");
	await on.user.type(keyField, `${appKey}{Enter}`);

	await waitFor(() =>
		assert.deepEqual(
			on.log.calls.filter(({ method }) => method === "setGithubKey").map(({ args }) => args),
			[{ privateKey: appKey }],
		),
	);
	assert.deepEqual(changesSent(on), []);
	assert.ok("value" in keyField);
	assert.equal(keyField.value, "");
});

it("given a build whose setup failed after an earlier one was ready, the page says Setup failed, keeps the old snapshot and shows the log", async () => {
	const setupLog = "npm ERR! missing script: setup\nSetup exited with code 1.";
	const setupFailed = { ...newProject.build, phase: "setupFailed" as const, log: setupLog };
	const readySnapshot = "snapshot-before";

	const on = await opened({
		settings: { ...newProject, repo: helloWorldRepo, snapshot: readySnapshot, build: setupFailed },
		ticks: editorTicks,
	});

	assert.ok(await on.screen.findByText("Setup failed"));
	assert.ok(on.screen.getByText(/New chat Boxes keep the last good snapshot/));
	assert.equal(on.screen.getByRole("heading", { name: "Setup log" }).nextElementSibling?.textContent, setupLog);
});

it("given a branch that hasn't moved, choosing Check branch says so", async () => {
	const readySnapshot = "snapshot-before";
	const helloWorld: ProjectSettings = { ...newProject, repo: helloWorldRepo, snapshot: readySnapshot };
	const on = await opened({ settings: helloWorld, ticks: editorTicks, branchMoved: false });
	await on.user.click(await on.screen.findByRole("button", { name: "Check branch" }));

	assert.ok(await on.screen.findByText("The branch hasn't moved since the last build."));
});

it("given all 3 slots held, the quota line says 3 of 3 with no free slot, and names this project's snapshot and the Box of another", async () => {
	const thisProjects = "snapshot-this";

	const quota: SnapshotQuota = {
		max: 3,
		holders: [
			{ id: thisProjects, name: "pi-roam-project-a", box: "", boxId: "", project: true },
			{ id: "snapshot-other", name: "pi-roam-project-b", box: "", boxId: "", project: true },
			{ id: "snapshot-mine", name: "before-change", box: "workbench", boxId: "workbench-id", project: false },
		],
	};

	const helloWorld: ProjectSettings = { ...newProject, repo: helloWorldRepo, snapshot: thisProjects };
	const on = await opened({ settings: helloWorld, ticks: viewerTicks, quota });

	assert.ok(await on.screen.findByText("3 of 3 used across the organization"));
	assert.ok(on.screen.getByText("No free slot: a rebuild needs one, so delete a snapshot first."));
	assert.ok(on.screen.getByText("This project's snapshot"));
	assert.ok(on.screen.getByText("pi-roam-project-b"));
	assert.ok(on.screen.getByText("Taken from workbench"));
});

it("given a ready project snapshot that Cubicle no longer lists, the status reads Missing and Build reads Rebuild", async () => {
	const deletedAtCubicle = "snapshot-deleted-at-cubicle";
	const readyBuild = { ...newProject.build, phase: "ready" as const };

	const helloWorld: ProjectSettings = {
		...newProject,
		repo: helloWorldRepo,
		snapshot: deletedAtCubicle,
		build: readyBuild,
	};

	const on = await opened({ settings: helloWorld, ticks: editorTicks, quota: noSnapshotsOfThree });

	assert.ok(await on.screen.findByText("Missing"));
	assert.equal(on.screen.queryByText("Ready"), null);
	await on.user.click(on.screen.getByRole("button", { name: "Rebuild" }));
	await waitFor(() => assert.equal(buildsAsked(on), 1));
});

it("given a viewer, who can't manage the account, size and image read as Cubicle names them, not by ID", async () => {
	const smallOnDebianServer: ProjectSettings = { ...newProject, size: "small", image: "debian-cloud" };
	const on = await opened({ settings: smallOnDebianServer, ticks: viewerTicks });

	assert.ok(await on.screen.findByText("Debian server"));
	assert.ok(on.screen.getByText("Small · 2 vCPU, 4 GiB, 40 GiB disk"));
	assert.equal(on.screen.queryByText("debian-cloud"), null);
});

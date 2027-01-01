// Worker facet of `cubicle.boxes`:
// - Registers `CubicleBox` in the harness (`thingHarness`) and provides `MachineEnvs` so coding tools,
//   stdio MCP servers, HTTP fetches, and uploads execute inside the Box over SSH + `pi-env`.
// - Exposes `thingTools` so agents with Editor can create, start, pause, refresh, and snapshot Boxes.

import { agentTool, bool, contribute, defineFacet, int, obj, opt, str, Workspace } from "@earendil-works/pi-roam/v1";
import {
	chord,
	connectionFetch,
	openProcess,
	piEnvDaemons,
	RemoteExecutionEnv,
	remoteUploadsDir,
	sshConnection,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import { MachineEnvs } from "@earendil-works/pi-roam/v1/worker/environments";
import {
	answered,
	defineTool,
	getThingWith,
	makeAsAgents,
	thingHarness,
	thingTools,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	BaseImage,
	BoxSize,
	CubicleBox,
	CubicleBoxId,
	CubiclePreview,
	CubiclePreviewId,
	SnapshotResult,
} from "./contract.ts";
import { CubicleTargets } from "./own.ts";
import { boxesPlugin } from "./plugin.ts";
import { BoxConnections } from "./worker/host-connections.ts";

const BOX_FROM = `\`box\` from ${agentTool(Workspace.name, "things")} or a create/attach answer`;
const PREVIEW_FROM = `\`preview\` from ${agentTool(Workspace.name, "things")} or an open answer`;

const INSTRUCTIONS =
	"Cubicle Boxes are cloud Linux VMs that act as Pi Roam machines. Create or attach a Box, then move your session " +
	'to it with `pi__sessions__session__configure({ location: { machine: box, folder: "/home/cubicle" } })` to run ' +
	"coding tools and terminals inside it. To show a live web app running in the Box right beside the chat, bind the " +
	"server to `0.0.0.0`, call `cubicle__boxes__preview__open({ box, port, name?, path? })`, and open it with " +
	"`pi__things__workspace__open({ thing: preview })`. Use `pi__ports__forwards` when you only need a shareable link.";

const PREVIEW_INSTRUCTIONS =
	"Opens a live Cubicle Preview in a Pi Roam pane beside the chat. Call `open({ box, port, name?, path? })` " +
	"then `pi__things__workspace__open({ thing: preview })` so the person sees the live interactive app immediately.";

export default defineFacet((host, self) => {
	thingHarness(self, CubicleBox);
	thingHarness(self, CubiclePreview);

	thingTools(self, CubicleBox, {
		description: "Cubicle Boxes: create, attach, start, pause, refresh, and snapshot cloud Linux VMs.",
		instructions: INSTRUCTIONS,
		tools: ({ here }) => [
			createBoxTool(here),
			attachBoxTool(here),
			refreshBoxTool(),
			startBoxTool(),
			pauseBoxTool(),
			snapshotBoxTool(),
		],
	});

	thingTools(self, CubiclePreview, {
		description: "Live browser preview pane for HTTP/WebSocket servers running inside a Cubicle Box.",
		instructions: PREVIEW_INSTRUCTIONS,
		tools: ({ here }) => [openPreviewTool(here), navigatePreviewTool(), refreshPreviewTool()],
	});

	contribute(host, boxesPlugin.id("envs"), (part) => {
		// Machine callbacks can run outside a harness tool context, including during reload.
		const runtime = part.registry(WorkerRuntime);
		const connections = part.open(
			async () =>
				new BoxConnections({
					lookup: (machine, workspace, context) =>
						runtime.value.host.root(
							async (ctx) => (await ctx.get(CubicleTargets, { workspace, machine })).target(ctx),
							context,
						),
					sshConnection,
					piEnvDaemons,
					RemoteExecutionEnv,
					openProcess,
					connectionFetch,
				}),
			(opened) => opened.close(),
		);
		part.contribute(MachineEnvs, [
			{
				kind: CubicleBox.name,
				env: (machine, workspace, location, context) =>
					connections.value.env(machine as CubicleBoxId, workspace, location, context),
				process: (machine, workspace, location, options, context) =>
					connections.value.process(machine as CubicleBoxId, workspace, location, options, context),
				fetch: (machine, workspace, input, init, context) =>
					connections.value.fetch(machine as CubicleBoxId, workspace, input, init, context),
				uploads: async (machine, workspace, context) =>
					remoteUploadsDir(await connections.value.info(machine as CubicleBoxId, workspace, context)),
			},
		]);
	});
});

function createBoxTool(here: Parameters<NonNullable<Parameters<typeof thingTools>[2]["tools"]>>[0]["here"]) {
	return defineTool({
		name: "create",
		description:
			"Creates a new Cubicle Box and registers it as a machine in this workspace. Answers `{ box }` (the machine id).",
		parameters: obj({
			name: str({ min: 1, max: 128 }),
			boxName: opt(str({ max: 128 })),
			size: opt(BoxSize),
			baseImage: opt(BaseImage),
			snapshotId: opt(str({ max: 128 })),
			pauseOnIdleSeconds: opt(int({ min: 60 })),
			environment: opt(str({ max: 128 })),
		}),
		structuredOutputSchema: obj({ box: CubicleBoxId }),
		execute: async ({ name, boxName, size, baseImage, snapshotId, pauseOnIdleSeconds, environment }, _api, context) => {
			const box = await chord(
				(ctx) =>
					makeAsAgents(
						here,
						undefined,
						CubicleBox,
						{
							name,
							input: {
								mode: "create",
								...(boxName === undefined ? {} : { boxName }),
								...(size === undefined ? {} : { size }),
								...(baseImage === undefined ? {} : { baseImage }),
								...(snapshotId === undefined ? {} : { snapshotId }),
								...(pauseOnIdleSeconds === undefined ? {} : { pauseOnIdleSeconds }),
								...(environment === undefined ? {} : { environment }),
							},
						},
						ctx,
					),
				context,
			);
			return answered({ box });
		},
	});
}

function attachBoxTool(here: Parameters<NonNullable<Parameters<typeof thingTools>[2]["tools"]>>[0]["here"]) {
	return defineTool({
		name: "attach",
		description:
			"Attaches an existing Cubicle Box (by UUID, ORG/NAME, or NAME) as a machine and sets its pi-roam=true label. Answers `{ box }`.",
		parameters: obj({
			name: str({ min: 1, max: 128 }),
			boxRef: str({ min: 1, max: 256 }),
		}),
		structuredOutputSchema: obj({ box: CubicleBoxId }),
		execute: async ({ name, boxRef }, _api, context) => {
			const box = await chord(
				(ctx) => makeAsAgents(here, undefined, CubicleBox, { name, input: { mode: "attach", boxRef } }, ctx),
				context,
			);
			return answered({ box });
		},
	});
}

function refreshBoxTool() {
	return defineTool({
		name: "refresh",
		description: `Refreshes metadata and state of a Cubicle Box (${BOX_FROM}) from the Cubicle API.`,
		parameters: obj({ box: CubicleBoxId }),
		structuredOutputSchema: obj({}),
		replay: "safe",
		execute: async ({ box }, _api, context) => {
			await chord(async (ctx) => (await getThingWith(CubicleBox, box, "edit", ctx)).refresh({}, ctx), context);
			return answered({});
		},
	});
}

function startBoxTool() {
	return defineTool({
		name: "start",
		description: `Starts a paused Cubicle Box (${BOX_FROM}) and waits until it is running.`,
		parameters: obj({ box: CubicleBoxId }),
		structuredOutputSchema: obj({}),
		execute: async ({ box }, _api, context) => {
			await chord(async (ctx) => (await getThingWith(CubicleBox, box, "edit", ctx)).start({}, ctx), context);
			return answered({});
		},
	});
}

function pauseBoxTool() {
	return defineTool({
		name: "pause",
		description: `Pauses a Cubicle Box (${BOX_FROM}), saving guest memory by default.`,
		parameters: obj({ box: CubicleBoxId, includeMemory: opt(bool()) }),
		structuredOutputSchema: obj({}),
		execute: async ({ box, includeMemory }, _api, context) => {
			await chord(
				async (ctx) =>
					(await getThingWith(CubicleBox, box, "edit", ctx)).pause(
						includeMemory === undefined ? {} : { includeMemory },
						ctx,
					),
				context,
			);
			return answered({});
		},
	});
}

function snapshotBoxTool() {
	return defineTool({
		name: "snapshot",
		description: `Takes a snapshot of a Cubicle Box (${BOX_FROM}). Answers \`{ id, name, state }\`.`,
		parameters: obj({ box: CubicleBoxId, name: str({ min: 1, max: 128 }), includeMemory: opt(bool()) }),
		structuredOutputSchema: SnapshotResult,
		execute: async ({ box, name, includeMemory }, _api, context) => {
			const snap = await chord(
				async (ctx) =>
					(await getThingWith(CubicleBox, box, "edit", ctx)).snapshot(
						{ name, ...(includeMemory === undefined ? {} : { includeMemory }) },
						ctx,
					),
				context,
			);
			return answered(snap);
		},
	});
}

function openPreviewTool(here: Parameters<NonNullable<Parameters<typeof thingTools>[2]["tools"]>>[0]["here"]) {
	return defineTool({
		name: "open",
		description:
			`Opens a live browser preview pane for \`port\` on a Cubicle Box (${BOX_FROM}). ` +
			"Bind your server to `0.0.0.0`, then call `pi__things__workspace__open({ thing: preview })` to display it beside the chat.",
		parameters: obj({
			box: CubicleBoxId,
			port: int({ min: 1, max: 65_535 }),
			name: opt(str({ min: 1, max: 128 })),
			path: opt(str({ max: 1024 })),
		}),
		structuredOutputSchema: obj({ preview: CubiclePreviewId }),
		execute: async ({ box, port, name, path }, _api, context) => {
			const preview = await chord(
				(ctx) =>
					makeAsAgents(
						here,
						undefined,
						CubiclePreview,
						{
							name: name ?? `Browser :${port}`,
							input: {
								box,
								port,
								...(path === undefined ? {} : { path }),
							},
						},
						ctx,
					),
				context,
			);
			return answered({ preview });
		},
	});
}

function navigatePreviewTool() {
	return defineTool({
		name: "navigate",
		description: `Navigates an open Cubicle live preview (${PREVIEW_FROM}) to a new path (e.g. "/settings").`,
		parameters: obj({ preview: CubiclePreviewId, path: str({ max: 1024 }) }),
		structuredOutputSchema: obj({}),
		execute: async ({ preview, path }, _api, context) => {
			await chord(
				async (ctx) => (await getThingWith(CubiclePreview, preview, "edit", ctx)).navigate({ path }, ctx),
				context,
			);
			return answered({});
		},
	});
}

function refreshPreviewTool() {
	return defineTool({
		name: "refresh",
		description: `Refreshes the live preview link for a Cubicle preview (${PREVIEW_FROM}). Answers \`{ url }\`.`,
		parameters: obj({ preview: CubiclePreviewId }),
		structuredOutputSchema: obj({ url: str() }),
		execute: async ({ preview }, _api, context) => {
			const result = await chord(
				async (ctx) => (await getThingWith(CubiclePreview, preview, "read", ctx)).refresh({}, ctx),
				context,
			);
			return answered(result);
		},
	});
}

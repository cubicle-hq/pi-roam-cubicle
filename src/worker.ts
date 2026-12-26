// Worker facet of `cubicle.boxes`:
// - Registers `CubicleBox` in the harness (`thingHarness`) and provides `MachineEnvs` so coding tools,
//   stdio MCP servers, HTTP fetches, and uploads execute inside the Box over SSH + `pi-env`.
// - Moves each chat of a Box-per-chat project onto its own Box before its agent acts, and refuses its tool calls until
//   it sits there (`worker/chat-box.ts`).
// - Exposes `thingTools` so agents with Editor can create, start, pause, refresh, and snapshot Boxes, and list, restart
//   and read the logs of their services.

import {
	agentTool,
	arr,
	BACKGROUND_CONTEXT,
	bool,
	contribute,
	defineFacet,
	int,
	nul,
	obj,
	opt,
	str,
	union,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	type ConversationId,
	chord,
	connectionFetch,
	openProcess,
	RemoteExecutionEnv,
	remoteUploadsDir,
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
	BoxService,
	BoxSize,
	CubicleBox,
	CubicleBoxId,
	CubiclePreview,
	CubiclePreviewId,
	SnapshotResult,
} from "./contract.ts";
import { CubicleTargets } from "./own.ts";
import { boxesPlugin } from "./plugin.ts";
import { chatBoxPart } from "./worker/chat-box.ts";
import { BoxConnections } from "./worker/host-connections.ts";

const BOX_FROM = `\`box\` from ${agentTool(Workspace.name, "things")} or a create answer; this chat's own Box when left out`;
const PREVIEW_FROM = `\`preview\` from ${agentTool(Workspace.name, "things")} or an open answer`;

/** The Box a tool acts on: the one it names, else the chat's own (TDD D3). */
type BoxFor = (box: CubicleBoxId | undefined, api: { conversationId: ConversationId }) => CubicleBoxId;

const INSTRUCTIONS =
	"Cubicle Boxes are cloud Linux VMs that act as Pi Roam machines. Create a Box (at most 3 per chat, up to the " +
	"default size; only people attach or delete Boxes), then move your session " +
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
	const chatBoxOf = chatBoxPart(host);

	const boxFor: BoxFor = (box, api) => {
		const chosen = box ?? chatBoxOf(conversationKey(api.conversationId));

		if (chosen === undefined) {
			throw new Error("Name a `box`: this chat has no Box of its own.");
		}

		return chosen;
	};

	thingTools(self, CubicleBox, {
		description:
			"Cubicle Boxes: create, start, pause, refresh, and snapshot cloud Linux VMs, and list, restart and read " +
			"the logs of the services they run.",
		instructions: INSTRUCTIONS,
		tools: ({ here }) => [
			createBoxTool(here),
			refreshBoxTool(boxFor),
			startBoxTool(boxFor),
			pauseBoxTool(boxFor),
			snapshotBoxTool(boxFor),
			servicesTool(boxFor),
			restartServiceTool(boxFor),
			serviceLogsTool(boxFor),
		],
	});

	thingTools(self, CubiclePreview, {
		description: "Live browser preview pane for HTTP/WebSocket servers running inside a Cubicle Box.",
		instructions: PREVIEW_INSTRUCTIONS,
		tools: ({ here }) => [openPreviewTool(here, boxFor), navigatePreviewTool(), refreshPreviewTool()],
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
					drop: async (machine, workspace, ticket) => {
						await runtime.value.host.root(
							async (ctx) => (await ctx.get(CubicleTargets, { workspace, machine })).drop({ ticket }, ctx),
							BACKGROUND_CONTEXT,
						);
					},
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
			"Creates a new Cubicle Box, up to the default size, and registers it as a machine in this workspace; a chat's " +
			"agents make at most 3. Answers `{ box }` (the machine id).",
		parameters: obj({
			name: str({ min: 1, max: 128 }),
			size: opt(BoxSize),
			baseImage: opt(BaseImage),
			environment: opt(str({ max: 128 })),
		}),
		structuredOutputSchema: obj({ box: CubicleBoxId }),
		execute: async ({ name, ...asked }, api, context) => {
			// The call keys the make, so a rerun of this call gets the same Box (TDD D21).
			const input = { ...asked, mode: "create", call: api.callId } as const;
			const box = await chord((ctx) => makeAsAgents(here, undefined, CubicleBox, { name, input }, ctx), context);

			return answered({ box });
		},
	});
}

function refreshBoxTool(boxFor: BoxFor) {
	return defineTool({
		name: "refresh",
		description: `Refreshes metadata and state of a Cubicle Box (${BOX_FROM}) from the Cubicle API.`,
		parameters: obj({ box: opt(CubicleBoxId) }),
		structuredOutputSchema: obj({}),
		replay: "safe",
		execute: async ({ box }, api, context) => {
			await chord(
				async (ctx) => (await getThingWith(CubicleBox, boxFor(box, api), "edit", ctx)).refresh({}, ctx),
				context,
			);
			return answered({});
		},
	});
}

function startBoxTool(boxFor: BoxFor) {
	return defineTool({
		name: "start",
		description: `Starts a paused Cubicle Box (${BOX_FROM}) and waits until it is running.`,
		parameters: obj({ box: opt(CubicleBoxId) }),
		structuredOutputSchema: obj({}),
		execute: async ({ box }, api, context) => {
			await chord(
				async (ctx) => (await getThingWith(CubicleBox, boxFor(box, api), "edit", ctx)).start({}, ctx),
				context,
			);
			return answered({});
		},
	});
}

function pauseBoxTool(boxFor: BoxFor) {
	return defineTool({
		name: "pause",
		description: `Pauses a Cubicle Box (${BOX_FROM}), saving guest memory by default.`,
		parameters: obj({ box: opt(CubicleBoxId), includeMemory: opt(bool()) }),
		structuredOutputSchema: obj({}),
		execute: async ({ box, includeMemory }, api, context) => {
			await chord(
				async (ctx) =>
					(await getThingWith(CubicleBox, boxFor(box, api), "edit", ctx)).pause(
						includeMemory === undefined ? {} : { includeMemory },
						ctx,
					),
				context,
			);
			return answered({});
		},
	});
}

function snapshotBoxTool(boxFor: BoxFor) {
	return defineTool({
		name: "snapshot",
		description: `Takes a snapshot of a Cubicle Box (${BOX_FROM}). Answers \`{ id, name, state }\`.`,
		parameters: obj({ box: opt(CubicleBoxId), name: str({ min: 1, max: 128 }), includeMemory: opt(bool()) }),
		structuredOutputSchema: SnapshotResult,
		execute: async ({ box, name, includeMemory }, api, context) => {
			const snap = await chord(
				async (ctx) =>
					(await getThingWith(CubicleBox, boxFor(box, api), "edit", ctx)).snapshot(
						{ name, ...(includeMemory === undefined ? {} : { includeMemory }) },
						ctx,
					),
				context,
			);
			return answered(snap);
		},
	});
}

const SERVICE_FROM = "`name` from a services answer";

function servicesTool(boxFor: BoxFor) {
	return defineTool({
		name: "services",
		description:
			`Lists the services from the repo's .amp/services.yaml on a Cubicle Box (${BOX_FROM}): systemd's state, ` +
			"restarts, and whether frequent restarts make one unhealthy. Answers `{ services }`, null while the Box is " +
			"paused: this never wakes it.",
		parameters: obj({ box: opt(CubicleBoxId) }),
		structuredOutputSchema: obj({ services: union([arr(BoxService), nul()]) }),
		replay: "safe",
		execute: async ({ box }, api, context) => {
			const services = await chord(
				async (ctx) => (await getThingWith(CubicleBox, boxFor(box, api), "edit", ctx)).services({}, ctx),
				context,
			);

			return answered({ services });
		},
	});
}

function restartServiceTool(boxFor: BoxFor) {
	return defineTool({
		name: "restart-service",
		description: `Restarts a service (${SERVICE_FROM}) on a Cubicle Box (${BOX_FROM}), waking a paused Box first.`,
		parameters: obj({ box: opt(CubicleBoxId), name: str({ min: 1, max: 32 }) }),
		structuredOutputSchema: obj({}),
		execute: async ({ box, name }, api, context) => {
			await chord(
				async (ctx) =>
					(await getThingWith(CubicleBox, boxFor(box, api), "edit", ctx)).restartService({ name }, ctx),
				context,
			);

			return answered({});
		},
	});
}

function serviceLogsTool(boxFor: BoxFor) {
	return defineTool({
		name: "service-logs",
		description:
			`Reads the last 100 log lines of a service (${SERVICE_FROM}) on a Cubicle Box (${BOX_FROM}), ` +
			"oldest first, waking a paused Box first. Answers `{ logs }`.",
		parameters: obj({ box: opt(CubicleBoxId), name: str({ min: 1, max: 32 }) }),
		structuredOutputSchema: obj({ logs: str() }),
		replay: "safe",
		execute: async ({ box, name }, api, context) => {
			const logs = await chord(
				async (ctx) => (await getThingWith(CubicleBox, boxFor(box, api), "edit", ctx)).serviceLogs({ name }, ctx),
				context,
			);

			return answered({ logs });
		},
	});
}

function openPreviewTool(
	here: Parameters<NonNullable<Parameters<typeof thingTools>[2]["tools"]>>[0]["here"],
	boxFor: BoxFor,
) {
	return defineTool({
		name: "open",
		description:
			`Opens a live browser preview pane for \`port\` on a Cubicle Box (${BOX_FROM}). ` +
			"Bind your server to `0.0.0.0`, then call `pi__things__workspace__open({ thing: preview })` to display it beside the chat.",
		parameters: obj({
			box: opt(CubicleBoxId),
			port: int({ min: 1, max: 65_535 }),
			name: opt(str({ min: 1, max: 128 })),
			path: opt(str({ max: 1024 })),
		}),
		structuredOutputSchema: obj({ preview: CubiclePreviewId }),
		execute: async ({ box, port, name, path }, api, context) => {
			const preview = await chord(
				(ctx) =>
					makeAsAgents(
						here,
						undefined,
						CubiclePreview,
						{
							name: name ?? `Browser :${port}`,
							input: {
								box: boxFor(box, api),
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
		description:
			`Refreshes the live preview link for a Cubicle preview (${PREVIEW_FROM}). Answers \`{ url }\`, the bare ` +
			"address: it opens for org members who sign in, and the person's preview pane opens the app itself.",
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

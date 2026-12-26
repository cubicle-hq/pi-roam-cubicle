import assert from "node:assert/strict";
import { it } from "node:test";
import { IconButton } from "@earendil-works/elanor-react";
import { allow, constant, BACKGROUND_CONTEXT as context, defineFacet } from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { AgentKind, ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
	pageStandIns,
	type StandIn,
	type StandInValue,
	standIn,
	standInValue,
} from "@earendil-works/pi-roam/v1/testing/page";
import { Components, ComputerIcon, componentOf } from "@earendil-works/pi-roam/v1/web";
import { SessionLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { ComposerFooterView } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import { CubicleBox, type CubicleBoxId } from "../src/contract.ts";
import { type ChatStep, CubicleChatBox, CubicleChats } from "../src/own.ts";
import boxesWeb from "../src/web.tsx";

function unexpected(): never {
	throw new Error("Unexpected call");
}

const noStep: ChatStep = { step: "none", project: "", reason: "" };

/** Serves the chat's `CubicleChatBox` with the step `step` holds. */
function chatBoxAt({ step }: { step: StandInValue<ChatStep> }): StandIn {
	return {
		serve: (host) =>
			host.serve(CubicleChatBox, (_params, _principal, _admitted, self) => ({ step: step.watch(self) }), {
				admit: () => constant(allow({})),
			}),
	};
}
it("shows the remote Cubicle name and keeps the location picker when the chat moves", async () => {
	const session = ids.session("chat");
	const machine = ids.thing("box", CubicleBox);
	const folder = ids.folder("/home/cubicle");
	const location = standInValue({ machine, folder });
	let clicks = 0;
	const picker = defineFacet((_host, self) =>
		self.contribute(Components, [
			componentOf(SessionLocation, () => (
				<IconButton aria-label="Location" data-sessions-location="" onClick={() => clicks++}>
					<ComputerIcon />
				</IconButton>
			)),
		]),
	);
	const page = await pageStandIns(
		{
			tree: {
				workspace: ids.workspace("pi"),
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [
					{
						workspace: session,
						kind: ids.kind("pi.sessions.session"),
						name: "Chat",
						things: [
							{ thing: ids.thing("agent"), kind: AgentKind.name, name: "Agent", ticks: ["read"] },
							{ thing: machine, kind: CubicleBox.name, name: "Local alias", ticks: ["edit", "read"] },
						],
					},
				],
			},
			serve: [
				standIn(AgentKind, ({ self }) => ({
					main: constant(ROOT_MAIN),
					location: location.watch(self),
					settings: constant({ rows: [], moreAfter: false }),
					conversations: constant({ rows: [], moreAfter: false }),
					subagents: constant({ rows: [], moreAfter: false }),
					archivedSubagents: constant({ rows: [], moreAfter: false }),
					model: constant(null),
					setModel: unexpected,
					moveLocation: unexpected,
					setCompaction: unexpected,
					setMain: unexpected,
					addAgent: unexpected,
					setTools: unexpected,
					archiveAgent: unexpected,
				})),
				standIn(CubicleBox, () => ({
					status: constant("ready" as const),
					boxName: () => constant("roam-demo"),
					boxId: () => constant(""),
					org: () => constant(""),
					environment: () => constant(""),
					boxState: () => constant(""),
					size: () => constant(""),
					sshHost: () => constant(""),
					problem: () => constant(null),
					desktopInfo: unexpected,
					beginDesktop: unexpected,
					listeningPorts: unexpected,
					setEnvironment: unexpected,
					refresh: unexpected,
					start: unexpected,
					pause: unexpected,
					snapshot: unexpected,
					resize: unexpected,
					restart: unexpected,
					tryIt: unexpected,
					snapshots: unexpected,
					restore: unexpected,
					newBoxFrom: unexpected,
					reset: unexpected,
					deleteSnapshot: unexpected,
					deletion: unexpected,
					awakeHolders: unexpected,
					keep: unexpected,
					services: unexpected,
					restartService: unexpected,
					serviceLogs: unexpected,
					deleteRemote: unexpected,
				})),
				chatBoxAt({ step: standInValue(noStep) }),
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [
				{ name: "cubicle.boxes", facet: boxesWeb },
				{ name: "test.picker", facet: picker },
			],
			address: "/w/pi",
		},
		context,
	);
	try {
		page.render(
			<ComposerFooterView
				BuiltIn={({ pickers, location, figures }) => (
					<>
						{pickers}
						{location}
						{figures}
					</>
				)}
				pickers="Model"
				figures="Cost"
				location={<SessionLocation session={session} look="icon" />}
			/>,
		);
		assert.ok(await page.screen.findByText("roam-demo"));
		const badge = document.querySelector("[data-cubicle-location]");
		assert.ok(badge);
		assert.ok(badge.querySelector("[data-cubicle-logo]"));
		assert.equal(badge.textContent, "roam-demo");
		await page.user.click(page.screen.getByRole("button", { name: "Location" }));
		assert.equal(clicks, 1);
		location.set({ machine: ids.thing("other", CubicleBox), folder });
		await waitFor(() => assert.ok(!document.querySelector("[data-cubicle-location]")));
		assert.ok(page.screen.getByRole("button", { name: "Location" }));
	} finally {
		await page.close(context);
	}
});

type ComposerOffItsBox = {
	chatStep: StandInValue<ChatStep>;
	agentTicks: string[];
	moveLocation?: <T>(args: T) => Promise<null>;
	/** The chat's `CubicleChats`, which Try again calls. */
	chats?: { ensure: () => Promise<{ machine: CubicleBoxId; folder: string }>; moved: () => Promise<null> };
	/** Puts the chat on its Box instead, in `boxState`, for a person with the Box's edit tick. */
	onItsBox?: { boxState: StandInValue<string>; start: () => Promise<null> };
};

/** The composer of a chat whose Box is at `chatStep`, on This device or `onItsBox`, for a person with `agentTicks`. */
async function composerOffItsBox({
	chatStep,
	agentTicks,
	moveLocation = unexpected,
	chats = { ensure: unexpected, moved: unexpected },
	onItsBox,
}: ComposerOffItsBox) {
	const session = ids.session("chat");
	const chatBox = ids.thing("chat-box", CubicleBox);
	const onChatBox = { machine: chatBox, folder: ids.folder("/home/cubicle/repo") };
	const chatsStandIn = { ...chats, toolStarted: unexpected, toolEnded: unexpected };
	const thisDevice = { machine: ids.thing("this-device", Machine), folder: ids.folder("/home/me/project") };

	const page = await pageStandIns(
		{
			tree: {
				workspace: ids.workspace("pi"),
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [
					{
						workspace: session,
						kind: ids.kind("pi.sessions.session"),
						name: "Chat",
						things: [
							{ thing: ids.thing("agent"), kind: AgentKind.name, name: "Agent", ticks: agentTicks },
							{ thing: chatBox, kind: CubicleBox.name, name: "Chat Box", ticks: ["edit", "read"] },
						],
					},
				],
			},
			serve: [
				standIn(AgentKind, () => ({
					main: constant(ROOT_MAIN),
					location: constant(onItsBox ? onChatBox : thisDevice),
					settings: constant({ rows: [], moreAfter: false }),
					conversations: constant({ rows: [], moreAfter: false }),
					subagents: constant({ rows: [], moreAfter: false }),
					archivedSubagents: constant({ rows: [], moreAfter: false }),
					model: constant(null),
					setModel: unexpected,
					moveLocation,
					setCompaction: unexpected,
					setMain: unexpected,
					addAgent: unexpected,
					setTools: unexpected,
					archiveAgent: unexpected,
				})),
				chatBoxAt({ step: chatStep }),
				{ serve: (host) => host.serve(CubicleChats, () => chatsStandIn, { admit: () => constant(allow({})) }) },
				standIn(CubicleBox, ({ self }) => ({
					status: constant("ready" as const),
					boxName: () => constant("chat-box"),
					boxId: () => constant(""),
					org: () => constant(""),
					environment: () => constant(""),
					boxState: () => onItsBox?.boxState.watch(self) ?? constant(""),
					size: () => constant(""),
					sshHost: () => constant(""),
					problem: () => constant(null),
					desktopInfo: unexpected,
					beginDesktop: unexpected,
					listeningPorts: unexpected,
					setEnvironment: unexpected,
					refresh: unexpected,
					start: onItsBox?.start ?? unexpected,
					pause: unexpected,
					snapshot: unexpected,
					resize: unexpected,
					restart: unexpected,
					tryIt: unexpected,
					snapshots: unexpected,
					restore: unexpected,
					newBoxFrom: unexpected,
					reset: unexpected,
					deleteSnapshot: unexpected,
					deletion: unexpected,
					awakeHolders: unexpected,
					keep: unexpected,
					services: unexpected,
					restartService: unexpected,
					serviceLogs: unexpected,
					deleteRemote: unexpected,
				})),
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "cubicle.boxes", facet: boxesWeb }],
			address: "/w/pi",
		},
		context,
	);

	page.render(
		<ComposerFooterView
			BuiltIn={({ location }) => <>{location}</>}
			pickers="Model"
			figures="Cost"
			location={<SessionLocation session={session} look="icon" />}
		/>,
	);

	return page;
}

it("given a chat whose Box is being made, the composer shows each step, then the failure with its reason", async () => {
	const project = ids.thing("project");
	const chatStep = standInValue<ChatStep>({ ...noStep, step: "making", project });
	const page = await composerOffItsBox({ chatStep, agentTicks: ["read"] });

	try {
		const badge = () => document.querySelector("[data-cubicle-step]");
		await waitFor(() => assert.equal(badge()?.textContent, "Making this chat's Box…"));

		chatStep.set({ ...noStep, step: "moving", project });
		await waitFor(() => assert.equal(badge()?.textContent, "Moving to the Box…"));

		const makeFailure = "environment not found";
		chatStep.set({ ...noStep, step: "failed", project, reason: makeFailure });
		await waitFor(() => assert.equal(badge()?.textContent, "The chat's Box failed"));
		assert.equal(badge()?.querySelector("bdi")?.title, makeFailure);
		assert.equal(page.screen.queryByRole("button", { name: "Try again" }), null);
	} finally {
		await page.close(context);
	}
});

it("given a failed Box and a person who may move the chat, Try again ensures the Box, moves the chat there, then reports the move", async () => {
	const chatStep = standInValue<ChatStep>({
		step: "failed",
		project: ids.thing("project"),
		reason: "environment not found",
	});

	const chatBoxLocation = { machine: ids.thing("chat-box", CubicleBox), folder: "/home/cubicle/repo" };
	const calls: string[] = [];
	const moves: unknown[] = [];

	const page = await composerOffItsBox({
		chatStep,
		agentTicks: ["read", "configure"],
		moveLocation: async (args) => {
			calls.push("moveLocation");
			moves.push(args);

			return null;
		},
		chats: {
			ensure: async () => {
				calls.push("ensure");

				return chatBoxLocation;
			},
			moved: async () => {
				calls.push("moved");

				return null;
			},
		},
	});

	try {
		await page.user.click(await page.screen.findByRole("button", { name: "Try again" }));

		await waitFor(() => assert.deepEqual(calls, ["ensure", "moveLocation", "moved"]));
		assert.deepEqual(moves, [{ conversation: ROOT_MAIN, location: chatBoxLocation }]);
	} finally {
		await page.close(context);
	}
});

it("given a chat on its running Box, the composer offers no Wake until the Box pauses, and Wake starts it", async () => {
	const boxState = standInValue<string>("running");
	let startCalls = 0;

	const start = async () => {
		startCalls++;

		return null;
	};

	const page = await composerOffItsBox({
		chatStep: standInValue(noStep),
		agentTicks: ["read"],
		onItsBox: { boxState, start },
	});

	try {
		assert.ok(await page.screen.findByText("chat-box"));
		assert.equal(page.screen.queryByRole("button", { name: "Wake" }), null);

		boxState.set("paused");
		await page.user.click(await page.screen.findByRole("button", { name: "Wake" }));

		const onePress = 1;
		await waitFor(() => assert.equal(startCalls, onePress));
	} finally {
		await page.close(context);
	}
});

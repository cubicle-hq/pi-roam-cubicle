// Internal contracts shared only between this plugin's own facets (never exported).

import { int, method, nul, obj, oneOf, opt, Server, type Static, str, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { CubicleBoxId, CubicleProjectId } from "./contract.ts";
import { boxesPlugin } from "./plugin.ts";

/** Prepared SSH connection parameters for reaching a Cubicle Box over Cubicle's SSH Gateway. */
export const CubicleTarget = obj({
	host: str({ min: 1 }),
	user: str({ min: 1 }),
	port: opt(int({ min: 1, max: 65_535 })),
	configFile: opt(str()),
	identityAgent: opt(str()),
	identityFile: opt(str({ min: 1 })),
	knownHostsFile: str({ min: 1 }),
	hostKeyAlias: str({ min: 1 }),
	revision: int({ min: 0 }),
});
export type CubicleTarget = Static<typeof CubicleTarget>;

/** Where a worker reaches a Cubicle Box: the server's relay socket and a ticket for it, never a key (TDD D15). */
export const CubicleRelayTarget = obj({ socket: str({ min: 1 }), ticket: str({ min: 1 }), revision: int({ min: 0 }) });

export type CubicleRelayTarget = Static<typeof CubicleRelayTarget>;

/**
 * Worker-to-server contract: hands out a relay ticket for a Cubicle Box that the session's agent
 * is authorized to Work on in `workspace`. Never exposes the Cubicle API key. Each `target` takes one reference to the
 * session's ticket for the Box, and `drop` gives one back.
 */
export const CubicleTargets = boxesPlugin.remote("targets", {
	version: 2,
	params: { workspace: WorkspaceId, machine: CubicleBoxId },
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		target: method(undefined, CubicleRelayTarget),
		drop: method(obj({ ticket: str() }), nul()),
	},
});

/** Where the project build clones the repo, so where a chat works on its Box. */
export const chatFolder = "/home/cubicle/repo";

/**
 * For a chat of a Box-per-chat project, in its `workspace` (TDD D1): `ensure` answers where its awake Box works. Its
 * agents call it before each request; a person who may move the chat calls it for Try again (TDD D3).
 */
export const CubicleChats = boxesPlugin.remote("chats", {
	version: 1,
	params: { workspace: WorkspaceId, project: CubicleProjectId },
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		/** `by`: who the request answers, the person's own message or the agent's work (TDD D7); the agent by default. */
		ensure: method(obj({ by: opt(oneOf("person", "agent")) }), obj({ machine: CubicleBoxId, folder: str() })),
		/** After the move onto the Box `ensure` answered: `failure` says why it failed. */
		moved: method(obj({ failure: opt(str()) }), nul()),
		/** Tool call `call` started, or still runs: it holds the chat's Box awake 3 minutes more (TDD D7). */
		toolStarted: method(obj({ call: str() }), nul()),
		/** Tool call `call` ended: its hold ends, and the end counts as the agent's work. */
		toolEnded: method(obj({ call: str() }), nul()),
	},
});

/** Where ensuring a chat's Box stands (TDD D3); `none` until a chat of a Box-per-chat project first ensures it. */
export const ChatStep = obj({
	step: oneOf("none", "making", "moving", "ready", "failed"),
	project: str(),
	reason: str(),
});

export type ChatStep = Static<typeof ChatStep>;

/** For people on a chat's page (TDD D3): its Box's step. */
export const CubicleChatBox = boxesPlugin.remote("chat-box", {
	version: 1,
	params: { workspace: WorkspaceId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { step: ChatStep },
});

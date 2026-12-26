// Public contract of the Cubicle Boxes plugin (`cubicle.boxes`):
// - `CubicleAccount`: seeded at Global, stores the Cubicle API key in `pi.secrets` and SSH settings.
// - `CubicleBox`: implements `pi.environments.machine`, connects over Cubicle's SSH Gateway via `pi-env`.
// Data only: every facet imports it.

import {
	admin,
	arr,
	bool,
	editor,
	type IdOf,
	int,
	lit,
	method,
	nul,
	obj,
	oneOf,
	opt,
	Problem,
	participant,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { Machine } from "@earendil-works/pi-roam/v1/environments";
import { messages } from "./messages.ts";
import { boxesPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

/** Supported Cubicle Box sizes. */
export const SIZES = ["small", "default", "large", "xlarge"] as const;
export const BoxSize = oneOf(...SIZES);
export type BoxSize = Static<typeof BoxSize>;

/** Supported Cubicle base images (empty string means Cubicle's default). */
export const IMAGES = ["", "debian-desktop", "debian-cloud", "omarchy-desktop", "ubuntu-ci"] as const;
export const BaseImage = oneOf(...IMAGES);
export type BaseImage = Static<typeof BaseImage>;

/** Cubicle's sizes and images, with no prices as Cubicle lists none; `allowed` is false for a size the plan excludes. */
export const BoxOptions = obj({
	sizes: arr(obj({ id: BoxSize, vcpus: int(), memoryMiB: int(), diskGiB: int(), allowed: bool() })),
	images: arr(obj({ id: BaseImage, name: str(), available: bool() })),
});

export type BoxOptions = Static<typeof BoxOptions>;

export type BoxSizeInfo = BoxOptions["sizes"][number];

/** A remote Cubicle Box returned by listing the organization's Boxes. */
export const ListedRemoteBox = obj({
	id: str(),
	name: str(),
	org: str(),
	state: str(),
	size: str(),
	environment: opt(str()),
	sshHost: union([str(), nul()]),
});
export type ListedRemoteBox = Static<typeof ListedRemoteBox>;

export const RemoteBoxAction = obj({
	id: str({ min: 1, max: 128 }),
	org: str(),
	name: str(),
	change: union([
		obj({ kind: oneOf("pause", "start") }),
		obj({ kind: lit("rename"), name: str({ min: 1, max: 63 }) }),
	]),
});
export type RemoteBoxAction = Static<typeof RemoteBoxAction>;

/** A Box whose chat was deleted (PRD D7): when, and when the sweep deletes it as unused; "" until the loop sees it. */
export const DeletedChatBox = obj({ id: str(), name: str(), chatDeletedAt: str(), deleteAfter: str() });

export type DeletedChatBox = Static<typeof DeletedChatBox>;
export const validBoxName = (name: string) => /^[a-z0-9][a-z0-9-]{0,62}$/.test(name);

export const ProxyRule = obj({
	name: str(),
	mode: oneOf("reference", "automatic"),
	auth: oneOf("bearer", "x-api-key"),
	hosts: arr(str()),
	methods: arr(str()),
	paths: arr(str()),
});
export type ProxyRule = Static<typeof ProxyRule>;
export const ProjectEdit = obj({
	org: str(),
	endpoint: str(),
	project: str(),
	create: bool(),
	changes: arr(obj({ rule: ProxyRule, input: union([obj({ value: str() }), obj({ source: str() }), nul()]) })),
});
export type ProjectEdit = Static<typeof ProjectEdit>;
export const SecretSource = obj({ id: str(), rule: ProxyRule });
export const ProxyEnvironment = obj({
	boxCount: opt(int()),
	name: str(),
	directSecrets: int(),
	plainVariables: int(),
	rules: arr(ProxyRule),
});
export type ProxyEnvironment = Static<typeof ProxyEnvironment>;
export const SetEnvironment = obj({ environment: union([str({ min: 1, max: 63 }), nul()]) });

export const ApprovalLink = obj({ userCode: str(), url: str(), interval: int() });
export type ApprovalLink = Static<typeof ApprovalLink>;

export const BeginConnect = obj({ allowEnvironments: opt(bool()) });
export const PollConnect = obj({ userCode: str() });

/** Result of configuring the Cubicle account. */
export const ConfigureResult = obj({
	org: str(),
});
export type ConfigureResult = Static<typeof ConfigureResult>;

/** Input to `CubicleAccount.configure`. */
export const ConfigureAccountArgs = obj({
	apiKey: opt(str({ max: 512 })),
	org: opt(str({ max: 128 })),
	sshIdentityFile: opt(str({ max: 4096 })),
	defaultSize: opt(BoxSize),
	defaultBaseImage: opt(BaseImage),
});
export type ConfigureAccountArgs = Static<typeof ConfigureAccountArgs>;

/**
 * The Pi's Cubicle account configuration: one seeded at Global, holding the encrypted API key token
 * (in `pi.secrets`), optional org, SSH identity file path, and defaults for new Boxes.
 */
export const CubicleAccount = boxesPlugin.thing("account", {
	version: 1,
	seed: { name: "Cubicle", input: {} },
	input: obj({}),
	state: {
		configured: bool(),
		secretOwner: bool(),
		secretExpiry: str(),
		controllerUrl: str(),
		managedFingerprint: str(),
		expiresAt: str(),
		org: str(),
		sshIdentityFile: str(),
		defaultSize: BoxSize,
		defaultBaseImage: BaseImage,
		gatewayFingerprint: str(),
		problem: union([Problem, nul()]),
		/** Moves on every change to the Boxes this Pi made, such as a chat's deletion or Delete now. */
		madeChanges: int(),
	},
	methods: {
		authorizeSecrets: method(obj({}), ApprovalLink),
		revokeSecrets: method(obj({}), nul()),
		publish: method(ProjectEdit, ProxyEnvironment),
		sources: method(obj({}), arr(SecretSource)),
		beginConnect: method(BeginConnect, ApprovalLink),
		pollConnect: method(PollConnect, bool()),
		rotateKey: method(obj({}), nul()),
		checkConnection: method(obj({}), nul()),
		/** Saves credentials/settings; validates `apiKey` via `cubicle.me()` when provided. */
		configure: method(ConfigureAccountArgs, ConfigureResult),
		/** Removes the stored API key from Pi Secrets. */
		disconnect: method(obj({}), nul()),
		/** Lists Environment policy metadata without variable values. */
		listEnvironments: method(obj({}), arr(ProxyEnvironment)),
		listRemoteBoxes: method(obj({}), arr(ListedRemoteBox)),
		changeRemoteBox: method(RemoteBoxAction, nul()),
		deletedChatBoxes: method(obj({}), arr(DeletedChatBox)),
		boxOptions: method(obj({}), BoxOptions),
		/** Deletes the Box of a deleted chat now. */
		deleteChatBox: method(obj({ id: str() }), nul()),
		/** Clears the pinned SSH Gateway host keys so the next connection re-scans them. */
		clearGatewayTrust: method(obj({}), nul()),
	},
	ticks: {
		manage: {
			label: messages.message("tickManage"),
			for: "people",
			atLeast: admin,
			gives: [
				"configured",
				"secretOwner",
				"secretExpiry",
				"authorizeSecrets",
				"revokeSecrets",
				"publish",
				"sources",
				"controllerUrl",
				"managedFingerprint",
				"expiresAt",
				"beginConnect",
				"pollConnect",
				"rotateKey",
				"checkConnection",
				"org",
				"sshIdentityFile",
				"defaultSize",
				"defaultBaseImage",
				"gatewayFingerprint",
				"problem",
				"madeChanges",
				"configure",
				"disconnect",
				"listEnvironments",
				"listRemoteBoxes",
				"changeRemoteBox",
				"deletedChatBoxes",
				"boxOptions",
				"deleteChatBox",
				"clearGatewayTrust",
			],
		},
	},
});

export type CubicleAccountId = IdOf<typeof CubicleAccount>;
export const CubicleAccountId = str<CubicleAccountId>();

/** What creating or attaching a `CubicleBox` thing takes. */
export const CubicleBoxInput = union([
	obj({
		mode: lit("create"),
		boxName: opt(str({ max: 128 })),
		size: opt(BoxSize),
		baseImage: opt(BaseImage),
		pauseOnIdleSeconds: opt(int({ min: 60 })),
		environment: opt(str({ max: 128 })),
		proxyOnly: opt(bool()),
		/** An agent's tool call: making again from the same call gives the same Box. */
		call: opt(str({ min: 1, max: 128 })),
	}),
	obj({
		mode: lit("attach"),
		boxRef: str({ min: 1, max: 256 }),
	}),
	/** From the project's snapshot; making again with the same `key` gives the same Box. */
	obj({ mode: lit("snapshot"), project: str<CubicleProjectId>(), key: str({ min: 1, max: 200 }) }),
	/** From one of the org's snapshots, at its size, with its source Box's Environment and project. */
	obj({ mode: lit("copy"), snapshot: str({ min: 1, max: 256 }), key: str({ min: 1, max: 200 }) }),
	/** A fork of Cubicle Box `box`, without the labels that tie it to a chat, agent or owner; people only. */
	obj({ mode: lit("fork"), box: str({ min: 1, max: 256 }), key: str({ min: 1, max: 200 }) }),
]);
export type CubicleBoxInput = Static<typeof CubicleBoxInput>;

/** Snapshot summary returned by `CubicleBox.snapshot`. */
export const SnapshotResult = obj({
	id: str(),
	name: str(),
	state: str(),
});
export type SnapshotResult = Static<typeof SnapshotResult>;

/** The org's snapshot slots: its limit, absent when unlimited, and the snapshots holding them (R1.27). */
export const SnapshotQuota = obj({
	max: opt(int()),
	/** `project` marks a project snapshot, which a project build names `pi-roam-<project>`. */
	holders: arr(obj({ id: str(), name: str(), box: str(), boxId: str(), project: bool() })),
});

export type SnapshotQuota = Static<typeof SnapshotQuota>;

/** A service from the repo's .amp/services.yaml on a Box: systemd's state for it, and its restarts after an exit. */
export const BoxService = obj({ name: str(), state: str(), restarts: int(), recentRestarts: int(), healthy: bool() });

export type BoxService = Static<typeof BoxService>;

/** What holds a Box awake until `until` (an ISO time): another plugin, by its name, or "" for a chat's tool call. */
export const AwakeHolder = obj({ holder: str(), until: str() });

export type AwakeHolder = Static<typeof AwakeHolder>;

const ServiceName = obj({ name: str({ min: 1, max: 32 }) });

const SnapshotRef = obj({ snapshot: str({ min: 1, max: 256 }) });

export const DesktopInfo = obj({ managed: bool(), id: str(), image: str(), state: str(), name: str() });
export type DesktopInfo = Static<typeof DesktopInfo>;
/**
 * A Cubicle Box registered as a Pi Roam Machine (`implements: Machine`).
 * Connects over Cubicle's SSH Gateway (`ssh <boxId>@<sshHost>`) using `pi-env`.
 */
export const CubicleBox = boxesPlugin.thing("box", {
	implements: Machine,
	version: 1,
	make: { atLeast: editor },
	input: CubicleBoxInput,
	state: {
		boxId: str(),
		boxName: str(),
		org: str(),
		boxState: str(),
		environment: str(),
		size: str(),
		sshHost: str(),
		problem: union([Problem, nul()]),
	},
	methods: {
		desktopInfo: method(obj({}), DesktopInfo),
		beginDesktop: method(obj({}), union([str(), nul()])),
		listeningPorts: method(obj({}), union([arr(int()), nul()])),
		/** Replaces the Box Environment with a proxy Environment or detaches it. */
		setEnvironment: method(SetEnvironment, nul()),
		refresh: method(obj({}), nul()),
		/** Starts the Box and waits until it is running. */
		start: method(obj({}), nul()),
		/** Pauses the Box (saving memory by default). */
		pause: method(obj({ includeMemory: opt(bool()) }), nul()),
		/** Takes a snapshot of the Box. */
		snapshot: method(obj({ name: str({ min: 1, max: 128 }), includeMemory: opt(bool()) }), SnapshotResult),
		/** Changes the Box's size in place; the Box reboots and loses its memory. */
		resize: method(obj({ size: BoxSize }), nul()),
		/** Boots the Box fresh from disk, dropping its memory; its services start again. */
		restart: method(obj({}), nul()),
		/** Wakes the Box if paused, then runs `command` in a login shell for up to 30 seconds. */
		tryIt: method(obj({ command: str({ min: 1, max: 4096 }) }), obj({ exitCode: int(), log: str() })),
		/** Deletes the Box at Cubicle for good, then removes this machine from Pi Roam. */
		deleteRemote: method(obj({}), nul()),
		/** For a Box the plugin made: whether it's kept, else when the sweep deletes it as unused ("" before the loop saw it). */
		deletion: method(obj({}), union([obj({ keep: bool(), deleteAfter: str() }), nul()])),
		/** Spares a Box the plugin made from the sweep, or stops sparing it (PRD D7). */
		keep: method(obj({ keep: bool() }), nul()),
		/** Who holds the Box awake with a lease now (PRD D17). */
		awakeHolders: method(obj({}), arr(AwakeHolder)),
		/** The Box's services; null while it doesn't run, since reading them never wakes it. */
		services: method(obj({}), union([arr(BoxService), nul()])),
		/** Wakes the Box if paused, then restarts one of its services. */
		restartService: method(ServiceName, nul()),
		/** Wakes the Box if paused, then reads a service's last 100 log lines. */
		serviceLogs: method(ServiceName, str()),
		/** The org's snapshot slots and the snapshots holding them; this Box's carry its `boxId`. */
		snapshots: method(obj({}), SnapshotQuota),
		/** Restores one of this Box's snapshots onto it, in place; a paused Box stays paused. */
		restore: method(SnapshotRef, nul()),
		/** Makes a new Box beside this one from one of its snapshots, at the snapshot's size (R2.19). */
		newBoxFrom: method(SnapshotRef, nul()),
		deleteSnapshot: method(SnapshotRef, nul()),
		/** Swaps a fresh Box from the project snapshot in under this machine and deletes the old one; ID and links change. */
		reset: method(obj({}), nul()),
	},
	ticks: {
		// People only, so agents can't delete a Box (PRD D16).
		deleting: { label: messages.message("tickDelete"), for: "people", atLeast: editor, gives: ["deleteRemote"] },
		restoring: {
			label: messages.message("tickSnapshots"),
			for: "people",
			atLeast: editor,
			gives: ["snapshots", "restore", "newBoxFrom", "deleteSnapshot", "reset"],
		},
		desktop: {
			label: messages.message("tickDesktop"),
			for: "people",
			atLeast: editor,
			gives: ["desktopInfo", "beginDesktop"],
		},
		ports: {
			label: messages.message("tickPorts"),
			for: "people",
			atLeast: editor,
			gives: ["listeningPorts"],
		},
		secrets: { label: messages.message("tickSecrets"), for: "people", atLeast: admin, gives: ["setEnvironment"] },
		edit: {
			label: messages.message("tickEdit"),
			atLeast: editor,
			gives: [
				"boxId",
				"boxName",
				"org",
				"boxState",
				"environment",
				"size",
				"sshHost",
				"problem",
				"refresh",
				"start",
				"pause",
				"snapshot",
				"resize",
				"restart",
				"tryIt",
				"deletion",
				"keep",
				"awakeHolders",
				"services",
				"restartService",
				"serviceLogs",
			],
		},
	},
});

export type CubicleBoxId = IdOf<typeof CubicleBox>;
export const CubicleBoxId = str<CubicleBoxId>();

/** Input to making a `CubiclePreview` live browser pane for a port on a `CubicleBox`. */
export const CubiclePreviewInput = obj({
	box: CubicleBoxId,
	port: int({ min: 1, max: 65_535 }),
	path: opt(str({ max: 1024 })),
});
export type CubiclePreviewInput = Static<typeof CubiclePreviewInput>;

/** Live Cubicle Preview view id (`cubicle.boxes.preview`). */
export const CubiclePreviewView = boxesPlugin.view("preview");

/**
 * Live browser preview for a port running inside a `CubicleBox`:
 * embeds the Cubicle Preview URL directly in a Pi Roam pane beside the chat.
 */
export const CubiclePreview = boxesPlugin.thing("preview", {
	version: 1,
	make: { atLeast: editor },
	input: CubiclePreviewInput,
	state: {
		box: CubicleBoxId,
		port: int(),
		path: str(),
		/** The bare address: only an org member who signs in opens it, so agents may see it. */
		url: str(),
		/** The address with its token, which opens the app for anyone holding it: people only (`look`). */
		browserLink: str(),
		/** When the public share of `browserLink` ends, an ISO time; "" while not shared. */
		sharedUntil: str(),
		problem: union([Problem, nul()]),
	},
	methods: {
		pageTitle: method(obj({}), str()),
		/** Navigates the embedded preview to a different path on the same port. */
		navigate: method(obj({ path: str({ max: 1024 }) }), nul()),
		/** Mints a new token for the people's link (after a restart) and answers the bare address. */
		refresh: method(obj({}), obj({ url: str() })),
		/** Shares `browserLink` publicly for `hours`; when they end, or at `stopSharing`, the token rotates. */
		share: method(obj({ hours: int({ min: 1, max: 168 }) }), nul()),
		/** Ends the public share now: a new token stops the shared link and its sessions, and the URL stays. */
		stopSharing: method(obj({}), nul()),
	},
	ticks: {
		read: {
			label: messages.message("tickPreviewRead"),
			atLeast: viewer,
			gives: ["box", "port", "path", "url", "problem", "pageTitle", "refresh"],
		},
		edit: {
			label: messages.message("tickPreviewEdit"),
			atLeast: participant,
			gives: ["box", "port", "path", "url", "problem", "pageTitle", "refresh", "navigate"],
		},
		look: {
			label: messages.message("tickPreviewLook"),
			for: "people",
			atLeast: viewer,
			gives: ["browserLink", "sharedUntil"],
		},
		sharing: {
			label: messages.message("tickPreviewShare"),
			for: "people",
			atLeast: editor,
			gives: ["share", "stopSharing"],
		},
	},
});

export type CubiclePreviewId = IdOf<typeof CubiclePreview>;
export const CubiclePreviewId = str<CubiclePreviewId>();

/** Where a project build is; a build a restart cut off carries on from its phase (`project.ts`). */
export const BUILD_PHASES = [
	"idle",
	"making",
	"setup",
	"snapshotting",
	"deleting",
	"ready",
	"setupFailed",
	"failed",
] as const;

/** A project build: its phase, its builder Box, the snapshot it made and its setup's output. */
export const ProjectBuild = obj({
	phase: oneOf(...BUILD_PHASES),
	/** Names the build to Cubicle, so a rerun after a restart makes no second Box or snapshot. */
	id: str(),
	builder: str(),
	/** Until ready, the snapshot the build made; once ready, the snapshot it replaced, until that is deleted. */
	snapshot: str(),
	log: str(),
	/** The commit the build cloned; Check branch builds again once the branch points elsewhere. */
	head: opt(str()),
});

export type ProjectBuild = Static<typeof ProjectBuild>;

/** A plain variable every shell and service on the project's Boxes gets (PRD D13); a value holds no line break. */
export const ProjectVariable = obj({
	name: str({ max: 128, pattern: "^[A-Za-z_][A-Za-z0-9_]*$" }),
	value: str({ max: 4096, pattern: "^[^\\n\\r]*$" }),
});

export type ProjectVariable = Static<typeof ProjectVariable>;

/** A lowercase host name with at least one dot, optionally `*.` for every name under it. */
export const EGRESS_HOST_PATTERN =
	"^(\\*\\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$";

/** A host the person adds to the project's allow-list, which nothing enforces yet (PRD D15). */
export const EgressHost = str({ max: 253, pattern: EGRESS_HOST_PATTERN });

/** Hosts other plugins add to every project's allow-list, under each plugin's manifest title. */
export const PluginHosts = arr(obj({ title: str(), hosts: arr(str()) }));

export type PluginHosts = Static<typeof PluginHosts>;

/** How a Box-per-chat project makes its chats' Boxes: the repo and branch they check out, and the Box's settings. */
export const ProjectSettings = obj({
	repo: str({ max: 256 }),
	branch: str({ max: 256 }),
	size: BoxSize,
	image: BaseImage,
	/** Give each chat its own Box. */
	perChat: bool(),
	environment: str({ max: 128 }),
	variables: arr(ProjectVariable, { max: 100 }),
	/** The person's additions to the default allow-list (`shared/egress.ts`). */
	egress: arr(EgressHost, { max: 200 }),
	/** The GitHub App installation whose one-hour tokens git uses on the project's Boxes (TDD D12). */
	githubAppId: str({ max: 32 }),
	githubInstallation: str({ max: 32 }),
	/** The vault token of the App's private key, "" when none; the key itself stays in `pi.secrets`. */
	githubKey: str(),
	/** The project snapshot every chat Box starts from; "" until a build is ready. */
	snapshot: str(),
	build: ProjectBuild,
});

export type ProjectSettings = Static<typeof ProjectSettings>;

/** The settings a save changes; the ones left out keep their value. */
export const ProjectChange = obj({
	repo: opt(str({ max: 256 })),
	branch: opt(str({ max: 256 })),
	size: opt(BoxSize),
	image: opt(BaseImage),
	perChat: opt(bool()),
	environment: opt(str({ max: 128 })),
	variables: opt(arr(ProjectVariable, { max: 100 })),
	egress: opt(arr(EgressHost, { max: 200 })),
	githubAppId: opt(str({ max: 32 })),
	githubInstallation: opt(str({ max: 32 })),
});

export type ProjectChange = Static<typeof ProjectChange>;

/** A Box-per-chat project: one per place, the nearest applying; every chat below holds it for its agents. */
export const CubicleProject = boxesPlugin.thing("project", {
	version: 1,
	override: true,
	make: { atLeast: editor, for: "people" },
	state: { settings: ProjectSettings },
	methods: {
		change: method(ProjectChange, nul()),
		build: method(obj({}), nul()),
		snapshotQuota: method(obj({}), SnapshotQuota),
		/** Cubicle's sizes and images, so every reader sees their names. */
		boxOptions: method(obj({}), BoxOptions),
		/** The hosts other plugins add to the allow-list, under each plugin's title. */
		pluginHosts: method(obj({}), PluginHosts),
		/** Builds again in the background if the branch head moved since the last build. */
		checkBranch: method(obj({}), obj({ moved: bool() })),
		/** Keeps the GitHub App's private key, in PEM, in the vault. */
		setGithubKey: method(obj({ privateKey: str({ max: 8192 }) }), nul()),
	},
	ticks: {
		chat: { label: messages.message("tickProjectChat"), for: "agents", atLeast: participant, gives: ["settings"] },
		read: {
			label: messages.message("tickProjectRead"),
			for: "people",
			atLeast: viewer,
			gives: ["settings", "snapshotQuota", "boxOptions", "pluginHosts"],
		},
		edit: {
			label: messages.message("tickProjectEdit"),
			for: "people",
			atLeast: editor,
			gives: ["read", "change", "build", "checkBranch", "setGithubKey"],
		},
	},
});

export type CubicleProjectId = IdOf<typeof CubicleProject>;

export const CubicleProjectId = str<CubicleProjectId>();

// Server contributions only. The source owns consent and can only publish to its fixed policy.
export type ProxySource = {
	rule: ProxyRule;
	provide(target: { org: string; endpoint: string; project: string }, signal?: AbortSignal): Promise<Uint8Array>;
};
export const ProxySources = boxesPlugin.registry<readonly ProxySource[], ReadonlyMap<string, ProxySource>>(
	"proxy-sources",
	{ version: 1 },
);

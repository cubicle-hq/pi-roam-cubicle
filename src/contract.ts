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
export const BeginConnect = obj({ allowDelete: bool(), allowEnvironments: opt(bool()) });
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
				"configure",
				"disconnect",
				"listEnvironments",
				"listRemoteBoxes",
				"changeRemoteBox",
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
		snapshotId: opt(str({ max: 128 })),
		pauseOnIdleSeconds: opt(int({ min: 60 })),
		environment: opt(str({ max: 128 })),
		proxyOnly: opt(bool()),
	}),
	obj({
		mode: lit("attach"),
		boxRef: str({ min: 1, max: 256 }),
	}),
]);
export type CubicleBoxInput = Static<typeof CubicleBoxInput>;

/** Snapshot summary returned by `CubicleBox.snapshot`. */
export const SnapshotResult = obj({
	id: str(),
	name: str(),
	state: str(),
});
export type SnapshotResult = Static<typeof SnapshotResult>;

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
		/** Permanently deletes the remote Box on Cubicle. */
		deleteRemote: method(obj({}), nul()),
	},
	ticks: {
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
				"deleteRemote",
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
		url: str(),
		problem: union([Problem, nul()]),
	},
	methods: {
		pageTitle: method(obj({}), str()),
		/** Navigates the embedded preview to a different path on the same port. */
		navigate: method(obj({ path: str({ max: 1024 }) }), nul()),
		/** Refreshes the Cubicle Preview link (regenerates the browser token after a restart). */
		refresh: method(obj({}), obj({ url: str() })),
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
	},
});

export type CubiclePreviewId = IdOf<typeof CubiclePreview>;
export const CubiclePreviewId = str<CubiclePreviewId>();

// Server contributions only. The source owns consent and can only publish to its fixed policy.
export type ProxySource = {
	rule: ProxyRule;
	provide(target: { org: string; endpoint: string; project: string }, signal?: AbortSignal): Promise<Uint8Array>;
};
export const ProxySources = boxesPlugin.registry<readonly ProxySource[], ReadonlyMap<string, ProxySource>>(
	"proxy-sources",
	{ version: 1 },
);

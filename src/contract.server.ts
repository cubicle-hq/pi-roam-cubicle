// The Cubicle Boxes plugin's API for other plugins' server code (TDD D14): `CubicleBoxHooks` wakes a Box as an agent's
// use would, waits until the caller's own readiness check passes, and holds a Box awake with a lease; `BoxReadiness` is
// where a plugin registers that check. `BoxServices` and `BoxSecrets` run a plugin's services on chat Boxes with secrets
// kept in tmpfs; `BoxSetupSteps`, `BoxCleanupPaths` and `BoxEgressHosts` shape the project snapshot and its allow-list.
// `BoxEvents` hears of each Box made, forked, restored or reset, and may stop a Box's delete. A plugin may make Boxes no
// chat owns, and fork, run on or delete only a Box it made; it keeps its own data per Box.
// Hook names avoid the five names Pi Roam reserves: then, release, granted, state and retry (R2.11).

import { arr, int, method, nul, obj, opt, type Static, str } from "@earendil-works/pi-roam/v1";
import { CubicleBoxId, CubicleProjectId } from "./contract.ts";
import { boxesPlugin } from "./plugin.ts";

/** A Box as other plugins see it: its machine, its ID and name at Cubicle, and its state there. */
export const BoxView = obj({ box: CubicleBoxId, boxId: str(), name: str(), state: str(), size: str() });

export type BoxView = Static<typeof BoxView>;

/** What a command on a Box printed and exited with. */
export const BoxCommandResult = obj({ exitCode: int(), stdout: str(), stderr: str() });

export type BoxCommandResult = Static<typeof BoxCommandResult>;

/** A plugin's check that its part of a Box is ready, by `name`; `run` runs a command on the Box as `cubicle`. */
export type BoxReadinessCheck = {
	name: string;
	check(box: BoxView, run: (argv: string[]) => Promise<BoxCommandResult>): Promise<boolean>;
};

/** Readiness checks other plugins' server facets contribute; the first check of a name wins. */
export const BoxReadiness = boxesPlugin.registry<readonly BoxReadinessCheck[], ReadonlyMap<string, BoxReadinessCheck>>(
	"box-readiness",
	{ version: 1 },
);

/** A service another plugin runs on chat Boxes: `command` runs in a shell, from the repo, as `cubicle`. */
export type BoxService = { name: string; command: string };

/** Each plugin's services, beside the plugin's source path (R2.17). */
export type PluginServices = readonly { plugin: string; services: readonly BoxService[] }[];

/** Services other plugins' server facets contribute; each project build installs them, and they start at each boot. */
export const BoxServices = boxesPlugin.registry<readonly BoxService[], PluginServices>("box-services", { version: 1 });

/**
 * Secrets for service `service`, as environment variables by name. A Box gets them in tmpfs when it's made, after each
 * boot, and again after each memory snapshot, which they leave beforehand; the service restarts each time to read them.
 */
export type BoxSecret = {
	service: string;
	values(box: Pick<BoxView, "box" | "boxId">): Promise<Record<string, string>>;
};

/** Secrets other plugins' server facets contribute for their services; the first for a service wins. */
export const BoxSecrets = boxesPlugin.registry<readonly BoxSecret[], ReadonlyMap<string, BoxSecret>>("box-secrets", {
	version: 1,
});

/** A step another plugin runs on the builder after the repo's `.agents/setup`: `script` runs in `sh -e`, from the repo, as
 * `cubicle`, so every chat Box starts with what it installed (R2.16). A step that fails fails the setup. */
export type BoxSetupStep = { name: string; script: string };

/** Setup steps other plugins' server facets contribute, beside each plugin's source path; each project build runs them. */
export const BoxSetupSteps = boxesPlugin.registry<
	readonly BoxSetupStep[],
	readonly { plugin: string; steps: readonly BoxSetupStep[] }[]
>("box-setup-steps", { version: 1 });

/** Absolute paths no copy of a Box may carry, such as a plugin's machine identity; each project build removes them, as
 * root, before the project snapshot (R2.18). */
export const BoxCleanupPaths = boxesPlugin.registry<
	readonly string[],
	readonly { plugin: string; paths: readonly string[] }[]
>("box-cleanup-paths", { version: 1 });

/** Hosts other plugins' work on a Box reaches; each project's allow-list shows them under the plugin's title, and
 * nothing enforces them yet (PRD D15). */
export const BoxEgressHosts = boxesPlugin.registry<
	readonly string[],
	readonly { plugin: string; hosts: readonly string[] }[]
>("box-egress-hosts", { version: 1 });

/** What happened to a Box: made, made from a snapshot, forked from another, restored onto one, or swapped by Reset. */
export type BoxEventKind = "made" | "fromSnapshot" | "forked" | "restored" | "reset";

/** A plugin's listener for Box events. A throw from `after` is only reported; a throw from `beforeDelete` stops the
 * delete, whoever asked for it (R2.20). */
export type BoxEventListener = {
	after?(event: { kind: BoxEventKind; box: BoxView }): Promise<void>;
	beforeDelete?(box: BoxView): Promise<void>;
};

/** Box event listeners other plugins' server facets contribute. */
export const BoxEvents = boxesPlugin.registry<readonly BoxEventListener[], readonly BoxEventListener[]>("box-events", {
	version: 1,
});

/** Box hooks for other plugins' server code; `caller` is the calling plugin's manifest name. */
export const CubicleBoxHooks = boxesPlugin.local("hooks", {
	version: 1,
	params: { caller: str() },
	members: {
		/** Wakes the Box as an agent's use would, through the wake gate, then waits until the `ready` check passes. */
		wake: method(obj({ box: CubicleBoxId, ready: opt(str()) }), BoxView),
		/**
		 * Holds the Box awake for `seconds`, without waking it. The lease ends at `releaseLease`, or `seconds` after its
		 * last `renewLease`, since nothing tells this plugin when its caller stops (R2.12).
		 */
		keepAwake: method(obj({ box: CubicleBoxId, seconds: int({ min: 30, max: 900 }) }), obj({ lease: str() })),
		/** Holds the lease for its `seconds` again from now; refuses once it ended, so take a new one. */
		renewLease: method(obj({ lease: str() }), nul()),
		/** Ends the lease; ending one that already ended does nothing. */
		releaseLease: method(obj({ lease: str() }), nul()),
		/** The Box as Cubicle reports it now; never wakes it. */
		boxView: method(obj({ box: CubicleBoxId }), BoxView),
		/** Runs `argv` as `cubicle` on a Box the caller made, waking it as `wake` does; refuses any other Box (R2.23). */
		run: method(
			obj({ box: CubicleBoxId, argv: arr(str()), timeoutSeconds: opt(int({ min: 1, max: 1800 })) }),
			BoxCommandResult,
		),
		/**
		 * Makes a Box in Pi from `project`'s snapshot, owned by the caller and by no chat; the same `key` answers the same
		 * Box. It pauses and expires like any other (R2.22).
		 */
		makePoolBox: method(obj({ project: CubicleProjectId, key: str({ min: 1, max: 100 }) }), BoxView),
		/**
		 * Forks a Box the caller made into a Box in Pi that the caller owns; the same `key` answers the same fork. The
		 * fork keeps the source's memory, but not its chat, agent or owner labels (R2.21). Each plugin's cleanup paths
		 * go, then that plugin's services restart (R2.18).
		 */
		forkBox: method(obj({ box: CubicleBoxId, key: str({ min: 1, max: 100 }) }), BoxView),
		/** Deletes a Box the caller made, at Cubicle and in Pi Roam, once every `beforeDelete` passes; refuses any other. */
		deleteBox: method(obj({ box: CubicleBoxId }), nul()),
		/** The caller's own data for the Box, "" until it sets some; deleted with the Box's thing. */
		boxData: method(obj({ box: CubicleBoxId }), str()),
		/** Sets the caller's own data for the Box; "" deletes it. */
		setBoxData: method(obj({ box: CubicleBoxId, value: str() }), nul()),
	},
});

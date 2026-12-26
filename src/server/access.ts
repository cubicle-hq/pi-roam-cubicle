// Server-side coordinator (`CubicleAccess`) for Cubicle API calls, secrets, Box lifecycle,
// and SSH target preparation (including SSH Gateway host-key pinning into `<dataDir>/cubicle/known_hosts`).

import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type BoxInfo, CubicleApiError, type CubicleBoxError } from "@cubicle-hq/sdk";
import {
	arr,
	BACKGROUND_CONTEXT,
	bool,
	Caller,
	type Ctx,
	constant,
	type FacetHost,
	int,
	invalid,
	keyed,
	lit,
	method,
	nul,
	obj,
	opt,
	type PiRoamPrincipal,
	Problem,
	type Reference,
	reportError,
	type Static,
	str,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
	acceptHostKey,
	forgetHostKey,
	type SshTarget as PiEnvTarget,
	ServerRuntime,
	scanHostKey,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import { machineAnswer, machineAvailable, reconnectMachine } from "@earendil-works/pi-roam/v1/server/environments";
import { Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { BoxCleanupPaths, type BoxEventKind, BoxEvents, BoxSecrets, BoxServices } from "../contract.server.ts";
import {
	ApprovalLink,
	AwakeHolder,
	BeginConnect,
	ConfigureAccountArgs,
	ConfigureResult,
	CubicleAccountId,
	CubicleBoxId,
	CubicleBoxInput,
	CubicleProjectId,
	DesktopInfo,
	ListedRemoteBox,
	PollConnect,
	ProjectEdit,
	ProxyEnvironment,
	type ProxySource,
	ProxySources,
	RemoteBoxAction,
	SecretSource,
	SetEnvironment,
	SnapshotResult,
	validBoxName,
} from "../contract.ts";
import { messages } from "../messages.ts";
import { CubicleTarget } from "../own.ts";
import { boxesPlugin } from "../plugin.ts";
import { fits } from "../shared/fits.ts";
import { cubicleApi, restart, restoreSnapshot, routeSsh, type UseCubicle, type UseRunner } from "./api.ts";
import { askedBeforeDelete, boxView, copy, fork, make, nextKey, reset, storedRecords, told } from "./boxes.ts";
import type { CubicleClient, CubicleClientFactory } from "./client.ts";
import { desktopSocket } from "./desktop.ts";
import { checkProxyEnvironment, describeEnvironment, readEnvironments } from "./environments.ts";
import { wakeGate } from "./gate.ts";
import { handProjectToken } from "./github.ts";
import { idleClocks, idleWindows, toolLeaseMs } from "./leases.ts";
import { agentLedger } from "./ledger.ts";
import { pauseIdle, sweepEveryMs } from "./loop.ts";
import {
	type Approval,
	beginApproval,
	gatewayFor,
	identityPath,
	missingPermissionsProblem,
	pollApproval,
	provision,
	removeFiles,
	signOut,
	unregister,
	verifyIdentity,
} from "./managed.ts";
import { clearSecrets, removePaths, writeSecrets, writeVariables } from "./on-box.ts";
import { problemOf } from "./problems.ts";
import { projectError, publishProject } from "./projects.ts";
import { boxRelay, gatedOpen, type RelayOpen } from "./relay.ts";
import { type BoxRunner, sshRunner } from "./runner.ts";
import { openServicePreviews, restartIfInstalled } from "./services.ts";
import { relayToBox, type SshLaunch, sshLaunch } from "./ssh.ts";
import { CubicleStore, emptyAccount, type StoredAccount, type StoredBox, type StoredMade } from "./store.ts";

/** Injectable hooks for `serveAccess` (used by unit tests). */
export type AccessHooks = {
	readonly createClient?: CubicleClientFactory;
	readonly scanHostKey?: typeof scanHostKey;
	readonly acceptHostKey?: typeof acceptHostKey;
	readonly forgetHostKey?: typeof forgetHostKey;
	/** Runs the plugin's jobs on a Box over SSH, for a sign-in without boxes:exec; tests run them with a local `sh`. */
	readonly ssh?: SshLaunch;
	/** Starts pi-env on a Box for a relay channel; tests start a local pi-env. */
	readonly connect?: RelayOpen;
	/** How long a relay ticket outlives its last reference; 2 minutes unless a test shortens it. */
	readonly relayGraceMs?: number;
};

/** One preview entry returned by `listPreviews` / `openPreview`. */
export const PreviewRecord = obj({
	port: int({ min: 1, max: 65_535 }),
	url: str(),
	browserUrl: opt(str()),
});
export type PreviewRecord = Static<typeof PreviewRecord>;

const ProblemDoc = obj({ problem: union([Problem, nul()]) });

const AccountProblems = boxesPlugin.document("account-problems", {
	schema: ProblemDoc,
	version: 1,
	keyed: true,
	initial: () => ({ problem: null }),
});

const BoxProblems = boxesPlugin.document("box-problems", {
	schema: ProblemDoc,
	version: 1,
	keyed: true,
	initial: () => ({ problem: null }),
});

/** Internal server coordinator contract for the Cubicle plugin. */
export const CubicleAccess = boxesPlugin.local("access", {
	version: 1,
	params: {},
	members: {
		controllerUrl: str(),
		/** Per-account last problem in memory (`null`: healthy). */
		accountProblems: keyed(ProblemDoc),
		/** Per-Box last problem in memory (`null`: healthy). */
		boxProblems: keyed(ProblemDoc),

		/** Configures the seeded Cubicle account (stores API key in `pi.secrets`). */
		sources: method(obj({}), arr(SecretSource)),
		authorizeSecrets: method(obj({ account: CubicleAccountId }), ApprovalLink),
		revokeSecrets: method(obj({ account: CubicleAccountId }), nul()),
		publish: method(obj({ account: CubicleAccountId, args: ProjectEdit }), ProxyEnvironment),
		beginConnect: method(obj({ account: CubicleAccountId, args: BeginConnect }), ApprovalLink),
		pollConnect: method(obj({ account: CubicleAccountId, args: PollConnect }), bool()),
		rotateKey: method(obj({ account: CubicleAccountId }), nul()),
		checkConnection: method(obj({ account: CubicleAccountId }), nul()),
		configureAccount: method(obj({ account: CubicleAccountId, args: ConfigureAccountArgs }), ConfigureResult),
		/** Removes the stored API key from `pi.secrets`. */
		disconnectAccount: method(obj({ account: CubicleAccountId }), nul()),
		/** Clears pinned SSH Gateway host keys. */
		clearGatewayTrust: method(obj({ account: CubicleAccountId }), nul()),
		/** Environment metadata and Box bindings. */
		listEnvironments: method(obj({ account: CubicleAccountId }), arr(ProxyEnvironment)),
		setEnvironment: method(obj({ machine: CubicleBoxId, args: SetEnvironment }), nul()),
		changeRemoteBox: method(obj({ account: CubicleAccountId, args: RemoteBoxAction }), nul()),
		listRemoteBoxes: method(obj({ account: CubicleAccountId }), arr(ListedRemoteBox)),

		/** Creates or attaches a Box during `CubicleBox`'s `making` hook; `agent` names the chat whose agent makes it, else "". */
		makeBox: method(obj({ machine: CubicleBoxId, input: CubicleBoxInput, agent: str() }), nul()),
		beginDesktop: method(obj({ machine: CubicleBoxId }), union([str(), nul()])),
		desktopInfo: method(obj({ machine: CubicleBoxId }), DesktopInfo),
		isRunning: method(obj({ machine: CubicleBoxId }), bool()),
		/** Refreshes a Box's metadata from Cubicle. */
		refreshBox: method(obj({ machine: CubicleBoxId }), nul()),
		/** Starts a Box and waits until running. */
		startBox: method(obj({ machine: CubicleBoxId }), nul()),
		/** Boots a Box fresh from disk, a person's wake, and has the loop's next tick hand its git token again. */
		restartBox: method(obj({ machine: CubicleBoxId }), nul()),
		/** Restores one of a Box's snapshots onto it, and has the loop's next tick hand its git token again. */
		restoreBox: method(obj({ machine: CubicleBoxId, snapshot: str() }), nul()),
		/** Swaps a fresh Box from the project snapshot in for the Box made under `key`, then deletes that Box. */
		resetBox: method(obj({ machine: CubicleBoxId, key: str() }), nul()),
		/** The agent, and the person when `person`, just used the Box (TDD D7). */
		used: method(obj({ machine: CubicleBoxId, person: bool() }), nul()),
		/**
		 * Holds the Box awake under `lease` while `held`, or ends its hold (TDD D7): a chat's tool call for 3 minutes, or
		 * plugin `holder` for `seconds`.
		 */
		hold: method(
			obj({ machine: CubicleBoxId, lease: str(), held: bool(), seconds: opt(int()), holder: opt(str()) }),
			nul(),
		),
		/** Holds `lease` for its length again; false once it ended or lapsed. */
		renewLease: method(obj({ lease: str() }), bool()),
		/** Ends `lease`, if held. */
		releaseLease: method(obj({ lease: str() }), nul()),
		/** Who holds the Box awake now. */
		awakeHolders: method(obj({ machine: CubicleBoxId }), arr(AwakeHolder)),
		/** One tick of the pause loop (TDD D9). */
		pauseIdle: method(obj({}), nul()),
		/** Pauses a Box. */
		pauseBox: method(obj({ machine: CubicleBoxId, includeMemory: opt(bool()) }), nul()),
		/** Takes a snapshot of a Box. */
		snapshotBox: method(obj({ machine: CubicleBoxId, name: str(), includeMemory: opt(bool()) }), SnapshotResult),
		/** Permanently deletes the remote Box on Cubicle. */
		deleteRemoteBox: method(obj({ machine: CubicleBoxId }), nul()),
		/** Cleans up local store state when a `CubicleBox` thing is deleted in Roam, pausing a made Box (PRD D7). */
		forgetBox: method(obj({ machine: CubicleBoxId }), nul()),

		/** Prepares an SSH connection target for a Box (pins SSH Gateway host key on first use). */
		prepareTarget: method(obj({ machine: CubicleBoxId }), CubicleTarget),
		/**
		 * The relay ticket `holder` shares for `machine`'s Box at `target`, one reference more (TDD D15). A `worker`'s
		 * ticket ends once its caller may no longer work on the Box in its workspace (PRD D20).
		 */
		relayTicket: method(
			obj({
				holder: str(),
				machine: CubicleBoxId,
				target: CubicleTarget,
				worker: opt(obj({ workspace: WorkspaceId, caller: Caller })),
			}),
			obj({ socket: str(), ticket: str() }),
		),
		/** Drops a reference to a relay ticket; the last one revokes it 2 minutes later. */
		dropTicket: method(obj({ ticket: str() }), nul()),
		/** Records a connection problem (or clears it with `null`) for a Box. */
		reportBoxProblem: method(
			obj({ machine: CubicleBoxId, revision: int(), problem: union([Problem, nul()]) }),
			nul(),
		),

		/** Lists Cubicle Previews for a Box (for `ForwardCarriers`). */
		listPreviews: method(obj({ machine: CubicleBoxId }), arr(PreviewRecord)),
		/** Creates/rotates a Cubicle Preview on `port` for a Box (for `ForwardCarriers`). */
		openPreview: method(obj({ machine: CubicleBoxId, port: int({ min: 1, max: 65_535 }) }), PreviewRecord),
		/** Deletes a Cubicle Preview on `port` for a Box (for `ForwardCarriers`). */
		closePreview: method(obj({ machine: CubicleBoxId, port: int({ min: 1, max: 65_535 }) }), nul()),
	},
});

const ROAM_LABEL = { "pi-roam": "true" };
const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();

/** Computes a compact SHA-256 fingerprint label from a list of OpenSSH known-hosts or public key lines. */
export function gatewayFingerprintOf(keys: readonly string[]): string {
	const first = keys[0];
	if (first === undefined) return "";
	const parts = first.trim().split(/\s+/);
	// Support both `<type> <base64>` and `<host> <type> <base64>` lines.
	const hasHostPrefix = parts.length >= 3 && !parts[0]!.startsWith("ssh-") && !parts[0]!.startsWith("ecdsa-");
	const keyType = hasHostPrefix ? (parts[1] ?? "") : (parts[0] ?? "");
	const blob = hasHostPrefix ? (parts[2] ?? "") : (parts[1] ?? "");
	if (blob === "") return "";
	const hash = createHash("sha256").update(Buffer.from(blob, "base64")).digest("base64").replace(/=+$/, "");
	return `${keyType} SHA256:${hash}`;
}

/** The SDK's refusal of a pause because the Box is still starting. */
const StartingRefusal = obj(
	{ name: lit("CubicleBoxError"), code: lit("box_superseded"), box: obj({ state: lit("starting") }, { open: true }) },
	{ open: true },
);

/** Whether Cubicle refused a pause because the Box is still starting. */
function stillStarting(error: unknown): error is CubicleBoxError {
	return fits(StartingRefusal, error);
}

/** Serves `CubicleAccess` on `host`. */
export function serveAccess(host: FacetHost<PiRoamPrincipal>, hooks: AccessHooks = {}): void {
	const doScan = hooks.scanHostKey ?? scanHostKey;
	const doAccept = hooks.acceptHostKey ?? acceptHostKey;
	const doForget = hooks.forgetHostKey ?? forgetHostKey;

	host.serve(ProxySources, {
		compose(table) {
			const entries = new Map<string, ProxySource>();
			for (const { plugin, value } of table)
				for (const source of value) {
					const id = `${plugin}/${source.rule.name}`;
					if (!entries.has(id)) entries.set(id, source);
				}
			return entries;
		},
	});
	host.serve(CubicleAccess, (_params, self) => {
		const sources = self.registry(ProxySources);
		const boxSecrets = self.registry(BoxSecrets);
		const boxEvents = self.registry(BoxEvents);
		const cleanupPaths = self.registry(BoxCleanupPaths);
		const pluginServices = self.registry(BoxServices);
		const runtime = self.registry(ServerRuntime);
		const store = self.get(CubicleStore, {});
		const secrets = self.get(Secrets, {});
		const things = self.get(Things, {});

		/** Whether `caller` may still work on `machine` in `workspace`, by the rule its CubicleTargets admission used. */
		const mayWork = async (
			{ workspace, caller }: { workspace: WorkspaceId; caller: Caller },
			machine: CubicleBoxId,
		) => machineAvailable(caller, await machineAnswer(things, workspace, machine, caller, BACKGROUND_CONTEXT));

		const accountProblems = self.document(AccountProblems);
		const boxProblems = self.document(BoxProblems);

		const setAccountProblem = (id: CubicleAccountId, problem: Problem | null, ctx: Ctx) =>
			accountProblems.change(
				id,
				(draft) => {
					draft.problem = problem;
				},
				ctx,
			);

		const setBoxProblem = (id: CubicleBoxId, problem: Problem | null, ctx: Ctx) =>
			boxProblems.change(
				id,
				(draft) => {
					draft.problem = problem;
				},
				ctx,
			);

		const dataDir = () => join(runtime.value.dataDir, "cubicle");
		const api = cubicleApi(self, hooks.createClient);
		const { createClient, findAccountId, readAccount } = api;
		const controllerUrl = constant(api.controllerUrl);
		const pending = new Map<CubicleAccountId, Approval>();
		const machines = new Set<CubicleBoxId>();
		const gate = wakeGate();
		const clocks = idleClocks(idleWindows());
		const pauseRefusals = new Map<string, number>();
		const tokenHands = new Map<string, number>();
		const makeForAgent = agentLedger();
		let sweptAt = Number.NEGATIVE_INFINITY;
		const madeRecords = (ctx: Ctx) => storedRecords(store, ctx);
		async function resetConnections(ctx: Ctx<PiRoamPrincipal>) {
			await Promise.all([...machines].map((machine) => reconnectMachine(machine, ctx)));
		}
		// Serialize account writes with target preparation, including first-use pinning.
		let writes = Promise.resolve();
		function exclusive<T>(fn: () => Promise<T>) {
			const result = writes.then(fn);
			writes = result.then(
				() => {},
				() => {},
			);
			return result;
		}
		const knownHostsPath = (managed: boolean) => join(dataDir(), managed ? "verified_hosts" : "known_hosts");
		const hostKeyAliasFor = (sshHost: string) => `cubicle-gateway-${sshHost.replace(/[^a-zA-Z0-9._-]/g, "_")}`;

		async function readBox(machine: CubicleBoxId, ctx: Ctx): Promise<StoredBox> {
			const box = await store.boxes.get(machine, ctx);
			if (box === undefined || box.boxId === "") {
				throw invalid("args", `cubicle: box ${machine} not found`, {
					message: messages.message("noBox"),
				});
			}
			return box;
		}

		/** Tells other plugins' listeners that `kind` happened to `machine`'s Box, as last saved. */
		const tell = async (kind: BoxEventKind, machine: CubicleBoxId, ctx: Ctx) =>
			told(boxEvents.value, kind, boxView(machine, await readBox(machine, ctx)));

		const withClient = <T>(accountId: CubicleAccountId | undefined, use: UseCubicle<T>, ctx: Ctx) =>
			api.withCubicle(ctx, use, accountId);

		const withRunner = <T>(accountId: CubicleAccountId | undefined, use: UseRunner<T>, ctx: Ctx) =>
			api.withRunner(ctx, use, accountId);

		// A sign-in's jobs go over SSH through this gate, to the gateway whose host key the sign-in pinned.
		routeSsh(api.controllerUrl, (client, id, ctx) => {
			const targetOf = async ({ id: boxId, ssh }: BoxInfo) => {
				const { managed, gatewayHost: host } = await readAccount(id, ctx);

				if (!managed || ssh.host !== host) {
					throw new Error("Box SSH Gateway differs from the verified gateway.");
				}

				const identityFile = identityPath(dataDir(), managed.file);

				return {
					host,
					user: boxId,
					identityFile,
					knownHostsFile: knownHostsPath(true),
					hostKeyAlias: hostKeyAliasFor(host),
				};
			};

			return sshRunner({ gate, client, targetOf, launch: hooks.ssh ?? sshLaunch });
		});

		const background = <T>(use: UseCubicle<T>) => api.withCubicle(BACKGROUND_CONTEXT, use);

		const relay = self.open(
			() => boxRelay(gatedOpen(gate, background, hooks.connect ?? relayToBox), hooks.relayGraceMs),
			(opened) => opened.close(),
		);

		/** Hands Box `boxId` of `machine` each plugin's secrets for its service, unless `onlyIfMissing` and it has them. */
		async function handSecrets(runner: BoxRunner, machine: CubicleBoxId, boxId: string, onlyIfMissing = false) {
			for (const secret of boxSecrets.value.values()) {
				const values = await secret.values({ box: machine, boxId });
				await writeSecrets(runner, boxId, { service: secret.service, values, onlyIfMissing });
			}
		}

		/** Readies copy `boxId` of `machine`, which may resume its source's processes (R2.18): cleanup paths go, secrets
		 * come back and restart their services, then the other services of each plugin that named paths restart. */
		async function afterCopy(runner: BoxRunner, machine: CubicleBoxId, boxId: string) {
			const named = cleanupPaths.value.filter((each) => each.paths.length > 0);
			const paths = named.flatMap((each) => each.paths);

			if (paths.length > 0) {
				await removePaths(runner, boxId, paths);
			}

			await handSecrets(runner, machine, boxId);

			for (const { plugin, services } of pluginServices.value) {
				const restarts = named.some((each) => each.plugin === plugin) ? services : [];

				for (const { name } of restarts.filter((each) => !boxSecrets.value.has(each.name))) {
					await restartIfInstalled(runner, boxId, name);
				}
			}
		}

		/** How to make `machine`'s Box under `key` from `project`'s snapshot, with its variables, git token and previews. */
		async function fromProject(
			made: {
				client: CubicleClient;
				runner: BoxRunner;
				account: StoredAccount;
				machine: CubicleBoxId;
				project: CubicleProjectId;
				key: string;
			},
			ctx: Ctx,
		) {
			const { client, runner, account, machine, project: thing, key } = made;
			const project = await store.projects.get(thing, ctx);

			if (!project?.snapshot) {
				throw invalid("args", "cubicle: build the project snapshot first");
			}

			const { snapshot, size, environment, variables } = project;

			if (environment && account.managed) {
				await checkProxyEnvironment(client, environment, ctx.abortSignal);
			}

			const installId = await store.installId({}, ctx);
			const labels = { ...ROAM_LABEL, "pi-roam-made": installId, "pi-roam-project": thing };
			const hand = { runner, secrets, thing, project };

			const prepare = async (boxId: string) => {
				if (variables.length > 0 || environment) {
					await writeVariables(runner, boxId, variables);
				}

				await handProjectToken(hand, boxId, ctx);
				await handSecrets(runner, machine, boxId);
				await openServicePreviews(runner, client, boxId);
			};

			const spec = { key, snapshot, size, environment, labels };
			const record = { project: thing, thing: machine };

			return { client, records: madeRecords(ctx), record, spec, prepare, signal: ctx.abortSignal };
		}

		async function describeDesktop(
			client: CubicleClient,
			account: StoredAccount,
			boxId: string,
		): Promise<DesktopInfo> {
			const info = await client.boxes.get(boxId);
			return { managed: !!account.managed, id: info.id, name: info.name, state: info.state, image: info.baseImage };
		}

		async function saveBoxFromInfo(
			machine: CubicleBoxId,
			info: BoxInfo,
			previousRevision: number,
			ctx: Ctx,
		): Promise<void> {
			const stored: StoredBox = {
				boxId: info.id,
				boxName: info.name,
				org: info.org.name,
				boxState: info.state,
				environment: info.environment ?? "",
				size: info.size,
				sshHost: info.ssh.host ?? "",
				revision: previousRevision + 1,
			};
			await store.setBox({ thing: machine, box: stored }, ctx);
			await setBoxProblem(machine, null, ctx);
		}

		async function checkGateway(gateway: { host: string; publicKey: string }) {
			const alias = hostKeyAliasFor(gateway.host);
			const target = {
				host: gateway.host,
				hostKeyAlias: alias,
				knownHostsFile: knownHostsPath(true),
				configFile: "none",
				identityAgent: "none",
				identityFile: "none",
				user: "probe",
			};
			const line = `${alias} ${gateway.publicKey}`;
			const scanned = await doScan(target);
			if (!scanned.lines.some((value) => value.trim() === line))
				throw new Error("SSH Gateway host key does not match the Controller.");
			await doAccept(target, [line]);
			return line;
		}

		async function retire(dir: string, client: CubicleClient, key: { file: string; keyId: string }) {
			await unregister(client, key.keyId);
			await removeFiles(dir, key.file);
		}

		async function revokeToken(id: CubicleAccountId, token: string, ctx: Ctx) {
			await withSecret(
				secrets,
				{ thing: id, token },
				(bytes) => signOut(controllerUrl.value, DECODER.decode(bytes)),
				ctx,
			);
		}

		// Persist the previous identity until Cubicle confirms its removal. A retry can
		// then finish an interrupted renewal without replacing the new identity again.
		async function cleanupPrevious(id: CubicleAccountId, current: StoredAccount, client: CubicleClient, ctx: Ctx) {
			if (!current.managed?.previous) return;
			const { previous, ...managed } = current.managed;
			await retire(dataDir(), client, previous);
			if (previous.apiKeyToken) await revokeToken(id, previous.apiKeyToken, ctx);
			await store.setAccount({ thing: id, account: { ...current, managed } }, ctx);
			if (previous.apiKeyToken) await secrets.remove({ thing: id, token: previous.apiKeyToken }, ctx);
		}

		async function finishApproval(
			id: CubicleAccountId,
			current: StoredAccount,
			grant: NonNullable<Awaited<ReturnType<typeof pollApproval>>>,
			ctx: Ctx<PiRoamPrincipal>,
		) {
			const org = grant.connection.org.name;
			const connectionId = grant.connection.id;
			const client = createClient({ apiKey: grant.token, org });
			const dir = dataDir();
			let key: Awaited<ReturnType<typeof provision>> | undefined;
			let token = "";
			try {
				if (current.apiKeyToken && !current.managed) throw new Error("Disconnect the manual account first.");
				if (
					current.managed &&
					(current.managed.connectionId !== connectionId || current.managed.endpoint !== controllerUrl.value)
				)
					throw new Error("Disconnect before switching organizations.");
				const gateway = await gatewayFor(client, connectionId, org);
				const line = await checkGateway(gateway);
				await cleanupPrevious(id, current, client, ctx);
				key = await provision(dir, client);
				await verifyIdentity(dir, client, key);
				const bytes = ENCODER.encode(grant.token);
				try {
					token = await secrets.put({ thing: id, value: bytes }, ctx);
				} finally {
					bytes.fill(0);
				}
				const managed = {
					...(current.managed?.writer ? { writer: current.managed.writer } : {}),
					...key,
					endpoint: controllerUrl.value,
					connectionId,
					expiresAt: grant.expiresAt,
					...(current.managed
						? {
								previous: {
									file: current.managed.file,
									keyId: current.managed.keyId,
									apiKeyToken: current.apiKeyToken,
								},
							}
						: {}),
				};
				const next = {
					...current,
					managed,
					org,
					apiKeyToken: token,
					sshIdentityFile: "",
					gatewayHost: gateway.host,
					gatewayHostKeys: [line],
					revision: current.revision + 1,
				};
				await store.setActiveAccount({ account: id }, ctx);
				await store.setAccount({ thing: id, account: next }, ctx);
			} catch (error) {
				if (key) await retire(dir, client, key);
				if (token) await secrets.remove({ thing: id, token }, ctx);
				await signOut(controllerUrl.value, grant.token);
				throw error;
			}
			await resetConnections(ctx);
			await cleanupPrevious(id, await readAccount(id, ctx), client, ctx);
			await setAccountProblem(id, null, ctx);
		}

		async function clearWriter(account: CubicleAccountId, current: StoredAccount, ctx: Ctx) {
			const writer = current.managed?.writer;
			if (!writer || !current.managed) return;
			if (current.managed.endpoint !== controllerUrl.value) throw projectError();
			await revokeToken(account, writer.token, ctx);
			const { writer: _writer, ...managed } = current.managed;
			await store.setAccount({ thing: account, account: { ...current, managed } }, ctx);
			await secrets.remove({ thing: account, token: writer.token }, ctx);
		}
		return {
			controllerUrl,
			accountProblems,
			boxProblems,

			sources: async () => Array.from(sources.value, ([id, source]) => ({ id, rule: source.rule })),
			authorizeSecrets: ({ account }, ctx) =>
				exclusive(async () => {
					const current = await readAccount(account, ctx);
					if (!current.managed || current.managed.endpoint !== controllerUrl.value) throw projectError();
					await withClient(
						account,
						async (client) => {
							const connection = (await client.me()).apiKey?.connection;
							if (
								!connection?.permissions.includes("environments:use") ||
								!connection.permissions.includes("environments:read")
							)
								throw invalid("args", "missing permissions", {
									message: messages.message("environmentDenied"),
								});
						},
						ctx,
					);
					const attempt = await beginApproval(controllerUrl.value, false, ctx.abortSignal, true);
					pending.set(account, attempt);
					return { userCode: attempt.userCode, url: attempt.verificationUriComplete, interval: attempt.interval };
				}),
			revokeSecrets: ({ account }, ctx) =>
				exclusive(async () => {
					pending.delete(account);
					await clearWriter(account, await readAccount(account, ctx), ctx);
					return null;
				}),
			publish: ({ account, args }, ctx) =>
				exclusive(async () => {
					const current = await readAccount(account, ctx);
					const writer = current.managed?.writer;
					if (
						!writer ||
						Date.parse(writer.expiresAt) <= Date.now() ||
						args.org !== current.org ||
						args.endpoint !== controllerUrl.value ||
						current.managed?.endpoint !== controllerUrl.value
					)
						throw projectError();
					return withSecret(
						secrets,
						{ thing: account, token: writer.token },
						(bytes) =>
							publishProject(
								createClient({ org: current.org, apiKey: DECODER.decode(bytes) }),
								args,
								sources.value,
								ctx.abortSignal,
							),
						ctx,
					);
				}),
			beginConnect: ({ account, args }, ctx) =>
				exclusive(async () => {
					const current = await readAccount(account, ctx);
					if (current.apiKeyToken && !current.managed) throw new Error("Disconnect the manual account first.");
					const attempt = await beginApproval(
						controllerUrl.value,
						args.allowEnvironments ?? false,
						ctx.abortSignal,
					);
					pending.set(account, attempt);
					return { userCode: attempt.userCode, url: attempt.verificationUriComplete, interval: attempt.interval };
				}),
			pollConnect: ({ account, args }, ctx) =>
				exclusive(async () => {
					const attempt = pending.get(account);
					if (!attempt || attempt.userCode !== args.userCode) throw new Error("Start a new Cubicle connection.");
					const current = await readAccount(account, ctx);
					const grant = await pollApproval(controllerUrl.value, attempt, ctx.abortSignal);
					if (!grant) return false;
					pending.delete(account);
					if (attempt.application === "pi-roam-secrets") {
						const bytes = ENCODER.encode(grant.token);
						let token = "";
						try {
							if (
								!current.managed ||
								current.org !== grant.connection.org.name ||
								current.managed.endpoint !== controllerUrl.value
							)
								throw projectError();
							await clearWriter(account, current, ctx);
							token = await secrets.put({ thing: account, value: bytes }, ctx);
							await store.setAccount(
								{
									thing: account,
									account: {
										...current,
										managed: { ...current.managed, writer: { token, expiresAt: grant.expiresAt } },
									},
								},
								ctx,
							);
						} catch {
							if (token) await secrets.remove({ thing: account, token }, ctx);
							await signOut(controllerUrl.value, grant.token);
							throw projectError();
						} finally {
							bytes.fill(0);
						}
					} else await finishApproval(account, current, grant, ctx);
					return true;
				}),
			checkConnection: ({ account }, ctx) =>
				exclusive(async () => {
					const problem = await withClient(
						account,
						async (client, current) => {
							const identity = current.managed;
							if (!identity) {
								await client.me();

								return null;
							}
							const gateway = await gatewayFor(client, identity.connectionId, current.org);
							await checkGateway(gateway);
							await verifyIdentity(dataDir(), client, identity);
							await cleanupPrevious(account, current, client, ctx);

							// The account page shows this problem as the Reconnect banner.
							return missingPermissionsProblem(gateway.missing);
						},
						ctx,
					);

					await setAccountProblem(account, problem, ctx);
					return null;
				}),
			rotateKey: ({ account }, ctx) =>
				exclusive(async () => {
					await withClient(
						account,
						async (client, current) => {
							const identity = current.managed;
							if (!identity) throw new Error("Connect with Cubicle first.");
							const dir = dataDir();
							const gateway = await gatewayFor(client, identity.connectionId, current.org);
							const line = await checkGateway(gateway);
							await cleanupPrevious(account, current, client, ctx);
							const key = await provision(dir, client);
							const managed = { ...identity, ...key, previous: { file: identity.file, keyId: identity.keyId } };
							const next = {
								...current,
								managed,
								gatewayHost: gateway.host,
								gatewayHostKeys: [line],
								revision: current.revision + 1,
							};
							try {
								await verifyIdentity(dir, client, managed);
								await store.setAccount({ thing: account, account: next }, ctx);
							} catch (error) {
								await retire(dir, client, key);
								throw error;
							}
							await resetConnections(ctx);
							await cleanupPrevious(account, next, client, ctx);
						},
						ctx,
					);
					return null;
				}),
			configureAccount: ({ account: accountId, args }, ctx) =>
				exclusive(async () => {
					const current = await readAccount(accountId, ctx);
					let nextOrg = args.org !== undefined ? args.org.trim() : current.org;
					const nextIdentity =
						args.sshIdentityFile !== undefined ? args.sshIdentityFile.trim() : current.sshIdentityFile;
					const nextSize = args.defaultSize ?? current.defaultSize;
					const nextImage = args.defaultBaseImage ?? current.defaultBaseImage;

					let token = current.apiKeyToken;
					const providedKey = args.apiKey?.trim();
					if (current.managed && (providedKey || nextIdentity || nextOrg !== current.org))
						throw new Error("Disconnect before switching to manual credentials.");
					pending.delete(accountId);

					if (providedKey) {
						try {
							const client = createClient({
								apiKey: providedKey,
								...(nextOrg === "" ? {} : { org: nextOrg }),
							});
							const me = await client.me();
							if (nextOrg === "") nextOrg = me.orgs[0]?.name ?? "";
						} catch (error) {
							await setAccountProblem(accountId, problemOf(error), ctx);
							throw error;
						}
						const keyBytes = ENCODER.encode(providedKey);
						try {
							if (token === "") {
								token = await secrets.put({ thing: accountId, value: keyBytes }, ctx);
							} else {
								await secrets.replace({ thing: accountId, token, value: keyBytes }, ctx);
							}
						} finally {
							keyBytes.fill(0);
						}
					}

					const next: StoredAccount = {
						...current,
						apiKeyToken: token,
						...(providedKey ? { apiUrl: controllerUrl.value } : {}),
						org: nextOrg,
						sshIdentityFile: nextIdentity,
						defaultSize: nextSize,
						defaultBaseImage: nextImage,
						revision: current.revision + 1,
					};
					await store.setActiveAccount({ account: accountId }, ctx);
					await store.setAccount({ thing: accountId, account: next }, ctx);
					await setAccountProblem(accountId, null, ctx);
					await resetConnections(ctx);
					return { org: nextOrg };
				}),

			disconnectAccount: ({ account }, ctx) =>
				exclusive(async () => {
					pending.delete(account);
					const current = await readAccount(account, ctx);
					await clearWriter(account, current, ctx);
					const { managed, ...rest } = current;
					let warning: Problem | null = null;
					if (managed) {
						try {
							await withClient(
								account,
								async (client) => {
									await cleanupPrevious(account, current, client, ctx);
									await retire(dataDir(), client, managed);
								},
								ctx,
							);
							await revokeToken(account, current.apiKeyToken, ctx);
						} catch (error) {
							if (!(error instanceof CubicleApiError && error.status === 401)) throw error;
							// Expired or revoked credentials cannot remove remote keys.
							await removeFiles(dataDir(), managed.file);
							if (managed.previous) {
								await removeFiles(dataDir(), managed.previous.file);
								if (managed.previous.apiKeyToken)
									await secrets.remove({ thing: account, token: managed.previous.apiKeyToken }, ctx);
							}
							warning = { message: messages.message("remoteCleanup"), details: managed.fingerprint };
						}
					}
					await store.setAccount(
						{
							thing: account,
							account: {
								...rest,
								apiKeyToken: "",
								gatewayHost: "",
								gatewayHostKeys: [],
								revision: current.revision + 1,
							},
						},
						ctx,
					);
					await resetConnections(ctx);
					if (current.apiKeyToken) await secrets.remove({ thing: account, token: current.apiKeyToken }, ctx);
					await setAccountProblem(account, warning, ctx);
					return null;
				}),
			clearGatewayTrust: ({ account: accountId }, ctx) =>
				exclusive(async () => {
					const current = await readAccount(accountId, ctx);
					if (current.gatewayHost !== "") {
						const target: PiEnvTarget = {
							host: current.gatewayHost,
							knownHostsFile: knownHostsPath(!!current.managed),
							hostKeyAlias: hostKeyAliasFor(current.gatewayHost),
						};
						await doForget(target);
					}
					await store.setAccount(
						{
							thing: accountId,
							account: { ...current, gatewayHostKeys: [], gatewayHost: "", revision: current.revision + 1 },
						},
						ctx,
					);
					return null;
				}),

			listEnvironments: ({ account }, ctx) =>
				withClient(
					account,
					async (client) =>
						(await readEnvironments(() => client.environments.list({ signal: ctx.abortSignal }))).map(
							describeEnvironment,
						),
					ctx,
				),
			setEnvironment: async ({ machine, args: { environment } }, ctx) => {
				const box = await readBox(machine, ctx);
				const info = await withClient(
					undefined,
					async (client, account) => {
						if (account.org && account.org !== box.org)
							throw invalid("args", "cubicle: organization mismatch", {
								message: messages.message("environmentFailed"),
							});
						if (environment !== null) await checkProxyEnvironment(client, environment, ctx.abortSignal, box.org);
						return client.boxes.update(box.boxId, { environment }, { signal: ctx.abortSignal });
					},
					ctx,
				);
				await saveBoxFromInfo(machine, info, box.revision, ctx);
				if (machines.has(machine)) await reconnectMachine(machine, ctx);
				return null;
			},
			changeRemoteBox: async ({ account, args: { id, org, name, change } }, ctx) => {
				const options = { signal: ctx.abortSignal };
				const info = await withClient(
					account,
					async (client, stored) => {
						const box = await client.boxes.get(id, options);
						if (
							box.id !== id ||
							box.org.name !== org ||
							(stored.org && stored.org !== org) ||
							box.name !== name ||
							box.labels["pi-roam"] !== ROAM_LABEL["pi-roam"] ||
							(box.state !== "running" && box.state !== "paused") ||
							(change.kind === "start" && box.state !== "paused") ||
							(change.kind === "pause" && box.state !== "running")
						) {
							throw invalid("args", "cubicle: Box changed", { message: messages.message("remoteBoxChanged") });
						}
						if (change.kind === "rename") {
							if (!validBoxName(change.name))
								throw invalid("args", "cubicle: invalid name", { message: messages.message("renameRules") });
							try {
								return await client.boxes.update(id, { name: change.name }, options);
							} catch (error) {
								if (error instanceof CubicleApiError && error.code === "name_taken")
									throw invalid("args", "cubicle: Box name taken", {
										message: messages.message("boxNameTaken"),
									});
								throw error;
							}
						}

						if (change.kind === "pause") {
							gate.paused(id);

							return gate.withBox(id, () => client.boxes.pause(id, options));
						}

						gate.intent(id);

						return gate.admit(client, id, options.signal);
					},
					ctx,
				);
				const linked = await store.syncRemoteBox({ id, org, name: info.name, state: info.state }, ctx);
				for (const machine of linked) {
					await setBoxProblem(machine, null, ctx);
					if (change.kind !== "rename" && machines.has(machine)) await reconnectMachine(machine, ctx);
				}
				return null;
			},
			listRemoteBoxes: async ({ account: accountId }, ctx) => {
				try {
					const rows = await withClient(
						accountId,
						async (client) => {
							const listed: Static<typeof ListedRemoteBox>[] = [];
							for await (const box of client.boxes.list({ labels: ROAM_LABEL, signal: ctx.abortSignal })) {
								listed.push({
									id: box.id,
									name: box.name,
									org: box.org.name,
									state: box.state,
									size: box.size,
									...(box.environment ? { environment: box.environment } : {}),
									sshHost: box.ssh.host,
								});
							}
							return listed;
						},
						ctx,
					);

					// A list that works says nothing about the grant, so it keeps checkConnection's Reconnect problem.
					await accountProblems.change(
						accountId,
						(draft) => {
							if (draft.problem?.message.key !== "reconnectForPermissions") {
								draft.problem = null;
							}
						},
						ctx,
					);
					return rows;
				} catch (error) {
					await setAccountProblem(accountId, problemOf(error), ctx);
					throw error;
				}
			},

			makeBox: async ({ machine, input, agent }, ctx) => {
				if (agent !== "" && (input.mode === "attach" || input.mode === "fork")) {
					throw invalid("args", `cubicle: agents can't ${input.mode} Boxes; ask the person to do it`);
				}

				await withRunner(
					undefined,
					async (runner, client, account) => {
						let info: BoxInfo;

						if (input.mode === "create" && agent !== "") {
							const environment = input.environment?.trim() ?? "";

							// An agent's Box never gets direct secrets, so it may use only a proxy-only Environment.
							if (environment) {
								await checkProxyEnvironment(client, environment, ctx.abortSignal);
							}

							const size = input.size ?? account.defaultSize;
							const image = input.baseImage ?? account.defaultBaseImage;
							const labels = { ...ROAM_LABEL, "pi-roam-made": await store.installId({}, ctx) };
							const from = { session: agent, call: input.call ?? machine, thing: machine };
							const spec = { ...from, size, image, environment, labels, keys: () => store.madeOf({}, ctx) };
							info = await makeForAgent({ ...spec, client, records: madeRecords(ctx), signal: ctx.abortSignal });
						} else if (input.mode === "create") {
							const environment = input.environment?.trim();
							// Managed grants must never enable the old direct-secret path.
							if (environment && (input.proxyOnly || account.managed))
								await checkProxyEnvironment(client, environment, ctx.abortSignal);
							const size = input.size ?? account.defaultSize;
							const chosenImage = input.baseImage ?? account.defaultBaseImage;
							const created = await client.boxes.create(
								{
									...(input.boxName && input.boxName.trim() !== "" ? { name: input.boxName.trim() } : {}),
									size,
									labels: ROAM_LABEL,
									...(chosenImage !== "" ? { baseImage: chosenImage } : {}),
									...(input.pauseOnIdleSeconds !== undefined
										? { pauseOnIdleSeconds: input.pauseOnIdleSeconds }
										: {}),
									...(environment ? { environment } : {}),
								},
								{ signal: ctx.abortSignal },
							);
							info = await created.info();
						} else if (input.mode === "snapshot") {
							const { project, key } = input;
							info = await make(await fromProject({ client, runner, account, machine, project, key }, ctx));
						} else if (input.mode === "copy" || input.mode === "fork") {
							const labels = { ...ROAM_LABEL, "pi-roam-made": await store.installId({}, ctx) };
							const records = madeRecords(ctx);
							const prepare = (boxId: string) => afterCopy(runner, machine, boxId);
							const signal = ctx.abortSignal;
							const from = { key: input.key, labels, thing: machine, client, records, prepare, signal };
							info = await (input.mode === "copy"
								? copy({ ...from, snapshot: input.snapshot })
								: fork({ ...from, source: input.box }));
						} else {
							const options = { signal: ctx.abortSignal };
							info = await client.boxes.get(input.boxRef.trim(), options);
							if (info.labels["pi-roam"] !== ROAM_LABEL["pi-roam"]) {
								info = await client.boxes.update(info.id, { labels: ROAM_LABEL }, options);
							}

							// A deleted chat's Box, attached again, leaves the deleted-chat list and its record names this thing.
							const key = info.labels["pi-roam-key"];
							const record = key ? await store.made.get(key, ctx) : undefined;

							if (key && record?.boxId === info.id && record.chatDeletedAt !== "") {
								await store.setMade({ key, made: { ...record, thing: machine, chatDeletedAt: "" } }, ctx);
							}
						}
						await saveBoxFromInfo(machine, info, 0, ctx);
					},
					ctx,
				);

				if (input.mode !== "attach") {
					const kinds = { create: "made", snapshot: "made", copy: "fromSnapshot", fork: "forked" } as const;
					await tell(kinds[input.mode], machine, ctx);
				}

				return null;
			},

			desktopInfo: async ({ machine }, ctx) => {
				const box = await readBox(machine, ctx);
				return withClient(undefined, (client, account) => describeDesktop(client, account, box.boxId), ctx);
			},
			beginDesktop: async ({ machine }, ctx) => {
				const box = await readBox(machine, ctx);
				return withClient(
					undefined,
					async (client, account, key) =>
						desktopSocket(
							controllerUrl.value,
							key,
							await describeDesktop(client, account, box.boxId),
							ctx.abortSignal,
						),
					ctx,
				);
			},
			isRunning: async ({ machine }, ctx) => {
				const box = await readBox(machine, ctx);
				const info = await withClient(undefined, (client) => client.boxes.get(box.boxId), ctx);
				return info.state === "running";
			},
			refreshBox: async ({ machine }, ctx) => {
				const box = await readBox(machine, ctx);
				try {
					const info = await withClient(undefined, (client) => client.boxes.get(box.boxId), ctx);
					await saveBoxFromInfo(machine, info, box.revision, ctx);
				} catch (error) {
					await setBoxProblem(machine, problemOf(error), ctx);
					throw error;
				}
				return null;
			},

			startBox: async ({ machine }, ctx) => {
				const box = await readBox(machine, ctx);
				try {
					gate.intent(box.boxId);
					const info = await withClient(
						undefined,
						(client) => gate.admit(client, box.boxId, ctx.abortSignal),
						ctx,
					);
					await saveBoxFromInfo(machine, info, box.revision, ctx);
				} catch (error) {
					await setBoxProblem(machine, problemOf(error), ctx);
					throw error;
				}
				return null;
			},

			restartBox: async ({ machine }, ctx) => {
				const { boxId, revision } = await readBox(machine, ctx);
				gate.intent(boxId);

				const info = await withClient(
					undefined,
					(client, _account, apiKey) =>
						restart(client, { apiUrl: api.controllerUrl, apiKey }, boxId, ctx.abortSignal),
					ctx,
				);

				// A boot empties /run, token and all, and a Start may come back before the next tick sees it.
				tokenHands.delete(boxId);
				await saveBoxFromInfo(machine, info, revision, ctx);

				return null;
			},

			restoreBox: async ({ machine, snapshot }, ctx) => {
				const { boxId, revision } = await readBox(machine, ctx);
				const restore = (client: CubicleClient) => restoreSnapshot(client, boxId, snapshot, ctx.abortSignal);
				const info = await withClient(undefined, restore, ctx);

				// The snapshot's /run, if any, holds an old token or none.
				tokenHands.delete(boxId);
				await saveBoxFromInfo(machine, info, revision, ctx);
				await tell("restored", machine, ctx);

				return null;
			},

			resetBox: async ({ machine, key }, ctx) => {
				const { boxId, revision } = await readBox(machine, ctx);
				const record = await store.made.get(key, ctx);

				if (!record?.project || record.boxId !== boxId || !fits(CubicleProjectId, record.project)) {
					throw invalid("args", "cubicle: only a Box made from a project snapshot can be reset");
				}

				let next = nextKey(key);

				while (await store.made.get(next, ctx)) {
					next = nextKey(next);
				}

				const project = record.project;
				const swap = (box: BoxInfo) => saveBoxFromInfo(machine, box, revision, ctx);
				await withRunner(
					undefined,
					async (runner, client, account) => {
						const made = await fromProject({ client, runner, account, machine, project, key: next }, ctx);
						await reset({ ...made, old: { key, record }, swap });
					},
					ctx,
				);
				tokenHands.delete(boxId);
				await tell("reset", machine, ctx);

				return null;
			},

			used: async ({ machine, person }, ctx) => {
				const { boxId } = await readBox(machine, ctx);
				clocks.agentWorked(boxId);

				if (person) {
					clocks.personSpoke(boxId);
				}

				return null;
			},
			hold: async ({ machine, lease, held, seconds, holder }, ctx) => {
				const { boxId } = await readBox(machine, ctx);

				if (held) {
					clocks.hold(boxId, lease, seconds === undefined ? toolLeaseMs : seconds * 1000, holder);
				} else {
					clocks.drop(lease);
				}

				return null;
			},
			renewLease: async ({ lease }) => clocks.renew(lease),
			releaseLease: async ({ lease }) => {
				clocks.drop(lease);

				return null;
			},
			awakeHolders: async ({ machine }, ctx) => clocks.holders((await readBox(machine, ctx)).boxId),
			pauseIdle: async (_args, ctx) => {
				// A Pi that never made a Box has nothing to pause.
				const installId = (await store.meta.get("default", ctx))?.installId;

				if (!installId) {
					return null;
				}

				// The stored state drives the composer's Wake, so a pause from outside shows it too.
				const saw = async (machine: CubicleBoxId, info: BoxInfo) => {
					const box = await store.boxes.get(machine, ctx);

					if (box?.boxId === info.id && box.boxState !== info.state) {
						await saveBoxFromInfo(machine, info, box.revision, ctx);
					}
				};

				// As for a person's Pause: the kept connection closes first, and its reconnect waits at the lock.
				const pausing = async (machine: CubicleBoxId) => {
					if (machines.has(machine)) {
						await reconnectMachine(machine, ctx);
					}
				};

				const sweep = Date.now() - sweptAt >= sweepEveryMs;

				if (sweep) {
					sweptAt = Date.now();
				}

				const records = madeRecords(ctx);
				const listeners = boxEvents.value;
				const tick = { installId, clocks, gate, records, saw, pausing, refusals: pauseRefusals, listeners };

				const pause = (runner: BoxRunner, client: CubicleClient) => {
					const hand = async ({ project, thing }: StoredMade, boxId: string) => {
						if (!project || !fits(CubicleProjectId, project)) {
							return;
						}

						const settings = await store.projects.get(project, ctx);

						if (settings) {
							await handProjectToken({ runner, secrets, thing: project, project: settings }, boxId, ctx);
						}

						// A boot empties /run, so a Box seen coming back gets its secrets again.
						if (fits(CubicleBoxId, thing)) {
							await handSecrets(runner, thing, boxId, true);
						}
					};

					const rehand = { handed: tokenHands, hand };

					return pauseIdle({ ...tick, sweep, client, runner, rehand, signal: ctx.abortSignal });
				};

				await withRunner(undefined, pause, ctx);

				return null;
			},

			pauseBox: async ({ machine, includeMemory }, ctx) => {
				const box = await readBox(machine, ctx);
				gate.paused(box.boxId);

				// A Stop drops /run, token and all, as a Restart does.
				if (includeMemory === false) {
					tokenHands.delete(box.boxId);
				}

				const signal = ctx.abortSignal;
				const options = includeMemory === undefined ? { signal } : { includeMemory, signal };

				// Under the Box's lock, a reconnect waits for the pause, then admit refuses it. The kept connection closes
				// first: pi-env reconnects by itself once the pause drops it, and the gateway would wake the Box.
				const pause = async () => {
					if (machines.has(machine)) {
						await reconnectMachine(machine, ctx);
					}

					return withClient(undefined, (client) => client.boxes.pause(box.boxId, options), ctx);
				};

				try {
					const info = await gate.withBox(box.boxId, pause);
					await saveBoxFromInfo(machine, info, box.revision, ctx);
				} catch (error) {
					const message = messages.message("pauseWhileStarting");
					const refusal = stillStarting(error) ? invalid("args", error.message, { message }) : error;
					await setBoxProblem(machine, problemOf(refusal), ctx);
					throw refusal;
				}
				return null;
			},

			snapshotBox: async ({ machine, name, includeMemory }, ctx) => {
				const box = await readBox(machine, ctx);
				// A running Box's snapshot keeps its memory unless told not to, so other plugins' secrets leave first (R2.15).
				const keepsSecrets = boxSecrets.value.size > 0 && includeMemory !== false && box.boxState === "running";
				try {
					if (keepsSecrets) {
						await withRunner(undefined, (runner) => clearSecrets(runner, box.boxId), ctx);
					}

					const snap = await withClient(
						undefined,
						(client) =>
							client.boxes.snapshot(box.boxId, name, {
								...(includeMemory === undefined ? {} : { includeMemory }),
								signal: ctx.abortSignal,
							}),
						ctx,
					);
					await setBoxProblem(machine, null, ctx);
					return { id: snap.id, name: snap.name, state: snap.state };
				} catch (error) {
					await setBoxProblem(machine, problemOf(error), ctx);
					throw error;
				} finally {
					if (keepsSecrets) {
						await withRunner(undefined, (runner) => handSecrets(runner, machine, box.boxId), ctx);
					}
				}
			},

			deleteRemoteBox: async ({ machine }, ctx) => {
				const box = await readBox(machine, ctx);
				try {
					await askedBeforeDelete(boxEvents.value, boxView(machine, box));
					await withClient(
						undefined,
						(client) => client.boxes.delete(box.boxId, { signal: ctx.abortSignal }),
						ctx,
					);
					await store.setBox(
						{ thing: machine, box: { ...box, boxState: "deleted", revision: box.revision + 1 } },
						ctx,
					);
					await setBoxProblem(machine, null, ctx);
				} catch (error) {
					await setBoxProblem(machine, problemOf(error), ctx);
					throw error;
				}
				return null;
			},

			forgetBox: async ({ machine }, ctx) => {
				machines.delete(machine);

				// Deleting a chat pauses its Box and keeps the record, so the sweep deletes the Box 7 days after its last use.
				// Pi Roam retries this hook from the start, so each step is safe to repeat. A failed pause is only reported:
				// throwing would block the chat's deletion, and the loop pauses the Box once it's idle.
				for (const key of await store.madeOf({ thing: machine }, ctx)) {
					const record = await store.made.get(key, ctx);

					if (!record || record.boxId === "") {
						continue;
					}

					gate.paused(record.boxId);
					const options = { includeMemory: true, signal: ctx.abortSignal };
					await withClient(undefined, (client) => client.boxes.pause(record.boxId, options), ctx).catch((error) =>
						reportError(`cubicle: pausing box ${record.boxId} of a deleted chat`, error),
					);

					if (record.chatDeletedAt === "") {
						await store.setMade({ key, made: { ...record, chatDeletedAt: new Date().toISOString() } }, ctx);
					}
				}
				await store.clearBox({ thing: machine }, ctx);
				await store.clearBoxData({ thing: machine }, ctx);
				await boxProblems.retire(machine, ctx);
				return null;
			},

			prepareTarget: async ({ machine }, ctx) => {
				// The keeper's and workers' connections both come here, and the SSH gateway wakes any Box it reaches.
				const { boxId } = await readBox(machine, ctx);

				const prepared = async () => {
					const box = await readBox(machine, ctx);
					const accountId = await findAccountId(ctx);
					let account = await readAccount(accountId, ctx);

					if (!account.apiKeyToken)
						throw invalid("args", "Cubicle disconnected", { message: messages.message("notConfigured") });
					if (account.org && account.org !== box.org) throw new Error("This Box belongs to another organization.");
					machines.add(machine);
					let revision = box.revision;
					let sshHost = box.sshHost;
					if (sshHost === "") {
						const info = await withClient(accountId, (client) => client.boxes.get(box.boxId), ctx);
						sshHost = info.ssh.host ?? "";
						revision++;
						await saveBoxFromInfo(machine, info, box.revision, ctx);
					}
					if (sshHost === "") {
						const error = invalid("args", `cubicle: box ${box.boxId} has no SSH Gateway host`, {
							message: messages.message("noSshGateway"),
						});
						await setBoxProblem(machine, problemOf(error), ctx);
						throw error;
					}

					const knownHostsFile = knownHostsPath(!!account.managed);
					const hostKeyAlias = hostKeyAliasFor(sshHost);
					await mkdir(join(runtime.value.dataDir, "cubicle"), { recursive: true, mode: 0o700 });

					if (account.managed) {
						const identity = account.managed;
						const gateway = await withClient(
							accountId,
							(client) => gatewayFor(client, identity.connectionId, account.org),
							ctx,
						);
						if (gateway.host !== sshHost) throw new Error("Box SSH Gateway differs from the verified gateway.");
						const line = `${hostKeyAlias} ${gateway.publicKey}`;
						await doAccept({ host: sshHost, knownHostsFile, hostKeyAlias }, [line]);
						if (account.gatewayHost !== sshHost || account.gatewayHostKeys[0] !== line) {
							account = {
								...account,
								gatewayHost: sshHost,
								gatewayHostKeys: [line],
								revision: account.revision + 1,
							};
							await store.setAccount({ thing: accountId, account }, ctx);
						}
						return {
							host: sshHost,
							user: box.boxId,
							identityFile: identityPath(dataDir(), identity.file),
							configFile: "none",
							identityAgent: "none",
							knownHostsFile,
							hostKeyAlias,
							revision: revision + account.revision,
						};
					}
					const piTarget: PiEnvTarget = {
						host: sshHost,
						user: box.boxId,
						...(account.sshIdentityFile === "" ? {} : { identityFile: account.sshIdentityFile }),
						knownHostsFile,
						hostKeyAlias,
					};

					let pinnedLines = account.gatewayHost === sshHost ? account.gatewayHostKeys : [];
					if (pinnedLines.length === 0) {
						const scanned = await doScan(piTarget);
						pinnedLines = [...scanned.lines];
						account = {
							...account,
							gatewayHost: sshHost,
							gatewayHostKeys: pinnedLines,
							revision: account.revision + 1,
						};
						await store.setAccount({ thing: accountId, account }, ctx);
					}
					await doAccept(piTarget, pinnedLines);

					return {
						host: sshHost,
						user: box.boxId,
						...(account.sshIdentityFile === "" ? {} : { identityFile: account.sshIdentityFile }),
						knownHostsFile,
						hostKeyAlias,
						revision: revision + account.revision,
					};
				};

				// Under the Box's lock, a Pause waits until this target is out, and a reconnect during a Pause reads it paused.
				return gate.withBox(boxId, async () => {
					await withClient(undefined, (client) => gate.admit(client, boxId, ctx.abortSignal), ctx);

					return exclusive(prepared);
				});
			},

			relayTicket: async ({ holder, machine, target, worker }) => {
				const allowed = worker && (() => mayWork(worker, machine));

				return { socket: relay.value.socket, ticket: relay.value.take(holder, machine, target, allowed) };
			},

			dropTicket: async ({ ticket }) => {
				relay.value.drop(ticket);

				return null;
			},

			reportBoxProblem: async ({ machine, revision, problem }, ctx) => {
				const box = await store.boxes.get(machine, ctx);
				if (box === undefined) return null;
				const accountId = await findAccountId(ctx).catch(() => undefined);
				const account = accountId === undefined ? emptyAccount() : await readAccount(accountId, ctx);
				if (box.revision + account.revision === revision) {
					await setBoxProblem(machine, problem, ctx);
				}
				return null;
			},

			listPreviews: async ({ machine }, ctx) => {
				const box = await readBox(machine, ctx);
				return withClient(
					undefined,
					async (client) => {
						const previews = await client.boxes.previews(box.boxId).list();
						return previews.map((p) => ({ port: p.port, url: p.url }));
					},
					ctx,
				);
			},

			openPreview: async ({ machine, port }, ctx) => {
				const box = await readBox(machine, ctx);
				return withClient(
					undefined,
					async (client) => {
						const created = await client.boxes.previews(box.boxId).create(port);
						return { port: created.port, url: created.url, browserUrl: created.browserUrl };
					},
					ctx,
				);
			},

			closePreview: async ({ machine, port }, ctx) => {
				const box = await readBox(machine, ctx);
				await withClient(undefined, (client) => client.boxes.previews(box.boxId).delete(port), ctx);
				return null;
			},
		};
	});
}

/** Helper type for references to `CubicleAccess`. */
export type CubicleAccessRef = Reference<typeof CubicleAccess>;

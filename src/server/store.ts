// Durable Chord document store for Cubicle accounts, registered and made Boxes, Box-per-chat projects, and other
// plugins' data per Box.
// Never stores the Cubicle API key itself—only its opaque `pi.secrets` token.

import { randomUUID } from "node:crypto";
import {
	arr,
	bool,
	type Ctx,
	type FacetHost,
	int,
	keyed,
	method,
	nul,
	obj,
	opt,
	type PiRoamPrincipal,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";
import {
	BaseImage,
	BoxSize,
	CubicleAccountId,
	CubicleBoxId,
	CubiclePreviewId,
	CubicleProjectId,
	ProjectBuild,
	ProjectChange,
	ProjectSettings,
} from "../contract.ts";
import { boxesPlugin } from "../plugin.ts";
import { fits } from "../shared/fits.ts";

export const ManagedIdentity = obj({
	writer: opt(obj({ token: str(), expiresAt: str() })),
	file: str(),
	keyId: str(),
	fingerprint: str(),
	connectionId: str(),
	expiresAt: str(),
	endpoint: str(),
	previous: opt(obj({ file: str(), keyId: str(), apiKeyToken: opt(str()) })),
});
export type ManagedIdentity = Static<typeof ManagedIdentity>;

/** Persisted Cubicle account record (secret bytes live in `pi.secrets`, referenced by `apiKeyToken`). */
export const StoredAccount = obj({
	apiKeyToken: str(),
	apiUrl: opt(str()),
	managed: opt(ManagedIdentity),
	org: str(),
	sshIdentityFile: str(),
	defaultSize: BoxSize,
	defaultBaseImage: BaseImage,
	gatewayHostKeys: arr(str()),
	gatewayHost: str(),
	revision: int(),
});
export type StoredAccount = Static<typeof StoredAccount>;

/** Persisted Cubicle Box record, keyed by its Pi Roam thing id. */
export const StoredBox = obj({
	boxId: str(),
	boxName: str(),
	org: str(),
	boxState: str(),
	environment: str(),
	size: str(),
	sshHost: str(),
	revision: int(),
});
export type StoredBox = Static<typeof StoredBox>;

/** Persisted live preview metadata (never persists the bearer `browserUrl` token). */
export const StoredPreview = obj({
	box: CubicleBoxId,
	port: int(),
	path: str(),
});
export type StoredPreview = Static<typeof StoredPreview>;

/**
 * Persisted record of a Box the plugin made, keyed by its make key; `boxId` is "" while the make is reserved, and after
 * it failed or was swept. `lastUsedAt` and `chatDeletedAt` are ISO times, "" before the first; `keep` spares the Box from the sweep.
 * `owner` names the plugin, by manifest name, that made the Box for itself and alone may run on or delete it.
 */
export const StoredMade = obj({
	boxId: str(),
	org: str(),
	project: str(),
	thing: str(),
	lastUsedAt: str(),
	chatDeletedAt: str(),
	keep: bool(),
	owner: opt(str()),
});

export type StoredMade = Static<typeof StoredMade>;

/** Default account document before configuration. */
export function emptyAccount(): StoredAccount {
	return {
		apiKeyToken: "",
		org: "",
		sshIdentityFile: "",
		defaultSize: "default",
		defaultBaseImage: "",
		gatewayHostKeys: [],
		gatewayHost: "",
		revision: 0,
	};
}

/** Default Box document before it is populated. */
export function emptyBox(): StoredBox {
	return {
		boxId: "",
		boxName: "",
		org: "",
		boxState: "unknown",
		environment: "",
		size: "default",
		sshHost: "",
		revision: 0,
	};
}

/** Default preview document before it is populated. */
export function emptyPreview(): StoredPreview {
	return {
		box: "" as CubicleBoxId,
		port: 0,
		path: "/",
	};
}

const Accounts = boxesPlugin.document("accounts", {
	schema: StoredAccount,
	version: 3,
	// Keep the endpoint associated with v1 manual credentials. Chord validates the result.
	migrate(old, from) {
		if (from !== 1 && from !== 2) throw new Error("Unsupported Cubicle account version");
		return old as StoredAccount;
	},
	keyed: true,
	persist: true,
	initial: emptyAccount,
	checkpointWhen: () => true,
});

const Boxes = boxesPlugin.document("boxes", {
	schema: StoredBox,
	version: 2,
	migrate(old, from) {
		if (from !== 1) throw new Error("Unsupported Cubicle Box version");
		return { ...(old as Omit<StoredBox, "environment">), environment: "" };
	},
	keyed: true,
	persist: true,
	initial: emptyBox,
	checkpointWhen: () => true,
});

const Previews = boxesPlugin.document("previews", {
	schema: StoredPreview,
	version: 1,
	keyed: true,
	persist: true,
	initial: emptyPreview,
	checkpointWhen: () => true,
});

const notBuilt = (): Pick<ProjectSettings, "snapshot" | "build"> => ({
	snapshot: "",
	build: { phase: "idle", id: "", builder: "", snapshot: "", log: "" },
});

const noGithub = { githubAppId: "", githubInstallation: "", githubKey: "" };

const Projects = boxesPlugin.document("projects", {
	schema: ProjectSettings,
	version: 7,
	migrate(old, from) {
		if (from < 1 || from > 6) {
			throw new Error("Unsupported Cubicle project version");
		}

		// SAFETY: v1 held the settings without a snapshot or build, v2 without a GitHub App; v3 had no setupFailed
		// phase and v4 no build head, which may be absent; v5 had no variables, v6 no egress. Chord checks the result.
		const stored = old as Omit<ProjectSettings, "variables" | "egress"> & Partial<ProjectSettings>;
		const settings = { ...stored, variables: stored.variables ?? [], egress: stored.egress ?? [] };

		if (from >= 3) {
			return settings;
		}

		return from === 1 ? { ...settings, ...notBuilt(), ...noGithub } : { ...settings, ...noGithub };
	},
	keyed: true,
	persist: true,
	initial: (): ProjectSettings => ({
		repo: "",
		branch: "",
		size: "default",
		image: "debian-cloud",
		perChat: false,
		environment: "",
		variables: [],
		egress: [],
		...noGithub,
		...notBuilt(),
	}),
	checkpointWhen: () => true,
});

/** A made record with `fields`, not yet used, its chat not deleted, and not kept. */
export const madeRecord = (fields: Pick<StoredMade, "boxId" | "org" | "project" | "thing">): StoredMade => ({
	...fields,
	lastUsedAt: "",
	chatDeletedAt: "",
	keep: false,
});

/** What made v1 held: only the Box, org, project and thing. */
const MadeV1 = obj({ boxId: str(), org: str(), project: str(), thing: str() });

const Made = boxesPlugin.document("made", {
	schema: StoredMade,
	version: 3,
	migrate(old, from) {
		// v3 adds only the optional owner.
		if (from === 2 && fits(StoredMade, old)) {
			return old;
		}

		if (from !== 1 || !fits(MadeV1, old)) {
			throw new Error("Unsupported Cubicle made version");
		}

		return madeRecord(old);
	},
	keyed: true,
	persist: true,
	initial: () => madeRecord({ boxId: "", org: "", project: "", thing: "" }),
	checkpointWhen: () => true,
});

/** How many times the made records changed since the server started, under key "default"; pages watch it to list again. */
const MadeCount = obj({ count: int() });

const MadeChanges = boxesPlugin.document("made-changes", {
	schema: MadeCount,
	version: 1,
	keyed: true,
	initial: () => ({ count: 0 }),
});

/** A plugin's data for a Box, keyed by `<CubicleBox thing>/<plugin manifest name>`. */
const BoxDatum = obj({ value: str() });

const BoxData = boxesPlugin.document("box-data", {
	schema: BoxDatum,
	version: 1,
	keyed: true,
	persist: true,
	initial: () => ({ value: "" }),
	checkpointWhen: () => true,
});

/** `installId` names this Pi on the Boxes it makes; "" until `CubicleStore.installId` first reads it. */
const StoredMeta = obj({ activeAccount: str(), installId: str() });

/** What meta v1 held: only the active account. */
const MetaV1 = obj({ activeAccount: str() });

const Meta = boxesPlugin.document("meta", {
	schema: StoredMeta,
	version: 2,
	migrate(old, from) {
		if (from !== 1 || !fits(MetaV1, old)) {
			throw new Error("Unsupported Cubicle meta version");
		}

		return { ...old, installId: "" };
	},
	keyed: true,
	persist: true,
	initial: () => ({ activeAccount: "", installId: "" }),
	checkpointWhen: () => true,
});

/** Local store contract served on the Pi Roam server. */
export const CubicleStore = boxesPlugin.local("store", {
	version: 7,
	params: {},
	members: {
		meta: keyed(StoredMeta),
		accounts: keyed(StoredAccount),
		boxes: keyed(StoredBox),
		previews: keyed(StoredPreview),
		projects: keyed(ProjectSettings),
		made: keyed(StoredMade),
		madeChanges: keyed(MadeCount),
		boxData: keyed(BoxDatum),
		installId: method(obj({}), str()),
		setActiveAccount: method(obj({ account: str() }), nul()),
		setAccount: method(obj({ thing: CubicleAccountId, account: StoredAccount }), nul()),
		clearAccount: method(obj({ thing: CubicleAccountId }), nul()),
		syncRemoteBox: method(obj({ id: str(), org: str(), name: str(), state: str() }), arr(CubicleBoxId)),
		setBox: method(obj({ thing: CubicleBoxId, box: StoredBox }), nul()),
		clearBox: method(obj({ thing: CubicleBoxId }), nul()),
		setPreview: method(obj({ thing: CubiclePreviewId, preview: StoredPreview }), nul()),
		clearPreview: method(obj({ thing: CubiclePreviewId }), nul()),
		setProject: method(obj({ thing: CubicleProjectId, change: ProjectChange, githubKey: opt(str()) }), nul()),
		clearProject: method(obj({ thing: CubicleProjectId }), nul()),
		setBuild: method(obj({ thing: CubicleProjectId, build: ProjectBuild, snapshot: opt(str()) }), nul()),
		setMade: method(obj({ key: str(), made: StoredMade }), nul()),
		clearMade: method(obj({ key: str() }), nul()),
		/** The make keys of the records naming CubicleBox thing `thing`; without `thing`, every record's. */
		madeOf: method(obj({ thing: opt(str()) }), arr(str())),
		/** Sets `key`'s data (see `BoxData`); "" deletes it. */
		setBoxData: method(obj({ key: str(), value: str() }), nul()),
		/** Deletes every plugin's data for CubicleBox thing `thing`. */
		clearBoxData: method(obj({ thing: CubicleBoxId }), nul()),
	},
});

/** Serves `CubicleStore` on `host`. */
export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(CubicleStore, (_params, self) => {
		const meta = self.document(Meta);
		const accounts = self.document(Accounts);
		const boxes = self.document(Boxes);
		const previews = self.document(Previews);
		const projects = self.document(Projects);
		const made = self.document(Made);
		const madeChanges = self.document(MadeChanges);
		const boxData = self.document(BoxData);

		const changed = (ctx: Ctx) =>
			madeChanges.change(
				"default",
				(draft) => {
					draft.count++;
				},
				ctx,
			);

		return {
			meta,
			accounts,
			boxes,
			previews,
			projects,
			made,
			madeChanges,
			boxData,
			installId: (_args, ctx) =>
				meta.change(
					"default",
					(draft) => {
						if (draft.installId === "") {
							draft.installId = randomUUID();
						}

						return draft.installId;
					},
					ctx,
				),
			setActiveAccount: async ({ account }, ctx) => {
				await meta.change(
					"default",
					(draft) => {
						draft.activeAccount = account;
					},
					ctx,
				);
				return null;
			},
			setAccount: async ({ thing, account }, ctx) => {
				await accounts.change(
					thing,
					(draft) => {
						draft.apiKeyToken = account.apiKeyToken;
						if (account.apiUrl) draft.apiUrl = account.apiUrl;
						else delete draft.apiUrl;
						if (account.managed) draft.managed = { ...account.managed };
						else delete draft.managed;
						draft.org = account.org;
						draft.sshIdentityFile = account.sshIdentityFile;
						draft.defaultSize = account.defaultSize;
						draft.defaultBaseImage = account.defaultBaseImage;
						draft.gatewayHostKeys = [...account.gatewayHostKeys];
						draft.gatewayHost = account.gatewayHost;
						draft.revision = account.revision;
					},
					ctx,
				);
				return null;
			},
			clearAccount: async ({ thing }, ctx) => {
				await accounts.retire(thing, ctx);
				return null;
			},
			syncRemoteBox: async ({ id, org, name, state }, ctx) => {
				const matches: CubicleBoxId[] = [];
				for await (const key of boxes.keys(ctx)) {
					const box = await boxes.get(key, ctx);
					if (box?.boxId !== id || box.org !== org) continue;
					await boxes.change(
						key,
						(draft) => {
							draft.boxName = name;
							draft.boxState = state;
							draft.revision++;
						},
						ctx,
					);
					matches.push(key as CubicleBoxId);
				}
				return matches;
			},
			setBox: async ({ thing, box }, ctx) => {
				await boxes.change(
					thing,
					(draft) => {
						draft.boxId = box.boxId;
						draft.boxName = box.boxName;
						draft.org = box.org;
						draft.boxState = box.boxState;
						draft.environment = box.environment;
						draft.size = box.size;
						draft.sshHost = box.sshHost;
						draft.revision = box.revision;
					},
					ctx,
				);
				return null;
			},
			clearBox: async ({ thing }, ctx) => {
				await boxes.retire(thing, ctx);
				return null;
			},
			setPreview: async ({ thing, preview }, ctx) => {
				await previews.change(
					thing,
					(draft) => {
						draft.box = preview.box;
						draft.port = preview.port;
						draft.path = preview.path;
					},
					ctx,
				);
				return null;
			},
			clearPreview: async ({ thing }, ctx) => {
				await previews.retire(thing, ctx);
				return null;
			},
			setProject: async ({ thing, change, githubKey }, ctx) => {
				const key = githubKey === undefined ? null : { githubKey };
				await projects.change(thing, (draft) => Object.assign(draft, change, key), ctx);

				return null;
			},
			clearProject: async ({ thing }, ctx) => {
				await projects.retire(thing, ctx);

				return null;
			},
			setBuild: async ({ thing, build, snapshot }, ctx) => {
				await projects.change(
					thing,
					(draft) => {
						draft.build = build;

						if (snapshot !== undefined) {
							draft.snapshot = snapshot;
						}
					},
					ctx,
				);

				return null;
			},
			setMade: async ({ key, made: record }, ctx) => {
				await made.change(key, (draft) => Object.assign(draft, record), ctx);
				await changed(ctx);

				return null;
			},
			clearMade: async ({ key }, ctx) => {
				await made.retire(key, ctx);
				await changed(ctx);

				return null;
			},
			madeOf: async ({ thing }, ctx) => {
				const keys: string[] = [];

				for await (const key of made.keys(ctx)) {
					if (thing === undefined || (await made.get(key, ctx))?.thing === thing) {
						keys.push(key);
					}
				}

				return keys;
			},
			setBoxData: async ({ key, value }, ctx) => {
				if (value === "") {
					await boxData.retire(key, ctx);
				} else {
					await boxData.change(key, (draft) => Object.assign(draft, { value }), ctx);
				}

				return null;
			},
			clearBoxData: async ({ thing }, ctx) => {
				for await (const key of boxData.keys(ctx)) {
					if (key.startsWith(`${thing}/`)) {
						await boxData.retire(key, ctx);
					}
				}

				return null;
			},
		};
	});
}

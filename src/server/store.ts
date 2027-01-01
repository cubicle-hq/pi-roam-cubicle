// Durable Chord document store for Cubicle account settings and registered Cubicle Boxes.
// Never stores the Cubicle API key itself—only its opaque `pi.secrets` token.

import {
	arr,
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
import { BaseImage, BoxSize, CubicleAccountId, CubicleBoxId, CubiclePreviewId } from "../contract.ts";
import { boxesPlugin } from "../plugin.ts";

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

const Meta = boxesPlugin.document("meta", {
	schema: obj({ activeAccount: str() }),
	version: 1,
	keyed: true,
	persist: true,
	initial: () => ({ activeAccount: "" }),
	checkpointWhen: () => true,
});

/** Local store contract served on the Pi Roam server. */
export const CubicleStore = boxesPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		meta: keyed(obj({ activeAccount: str() })),
		accounts: keyed(StoredAccount),
		boxes: keyed(StoredBox),
		previews: keyed(StoredPreview),
		setActiveAccount: method(obj({ account: str() }), nul()),
		setAccount: method(obj({ thing: CubicleAccountId, account: StoredAccount }), nul()),
		clearAccount: method(obj({ thing: CubicleAccountId }), nul()),
		syncRemoteBox: method(obj({ id: str(), org: str(), name: str(), state: str() }), arr(CubicleBoxId)),
		setBox: method(obj({ thing: CubicleBoxId, box: StoredBox }), nul()),
		clearBox: method(obj({ thing: CubicleBoxId }), nul()),
		setPreview: method(obj({ thing: CubiclePreviewId, preview: StoredPreview }), nul()),
		clearPreview: method(obj({ thing: CubiclePreviewId }), nul()),
	},
});

/** Serves `CubicleStore` on `host`. */
export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(CubicleStore, (_params, self) => {
		const meta = self.document(Meta);
		const accounts = self.document(Accounts);
		const boxes = self.document(Boxes);
		const previews = self.document(Previews);
		return {
			meta,
			accounts,
			boxes,
			previews,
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
		};
	});
}

// `CubiclePreview` kind on the server (`thingServer`):
// manages live browser previews for ports inside a `CubicleBox`, keeping bearer `browserUrl` tokens in memory.

import {
	type Ctx,
	type FacetHost,
	keyed,
	method,
	nul,
	obj,
	type PiRoamPrincipal,
	Problem,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { CubiclePreview, CubiclePreviewId } from "../contract.ts";
import { boxesPlugin } from "../plugin.ts";
import { CubicleAccess } from "./access.ts";
import { previewTitle } from "./preview-title.ts";
import { problemOf } from "./problems.ts";
import { CubicleStore } from "./store.ts";

const PreviewSessionDoc = obj({
	baseUrl: str(),
	problem: union([Problem, nul()]),
});

const PreviewSessions = boxesPlugin.document("preview-sessions", {
	schema: PreviewSessionDoc,
	version: 1,
	keyed: true,
	initial: () => ({ baseUrl: "", problem: null }),
});

/** Local in-memory coordinator for `CubiclePreview` browser URLs and problems. */
const PreviewRegistry = boxesPlugin.local("preview-registry", {
	version: 1,
	params: {},
	members: {
		sessions: keyed(PreviewSessionDoc),
		setSession: method(obj({ thing: CubiclePreviewId, baseUrl: str(), problem: union([Problem, nul()]) }), nul()),
		clearSession: method(obj({ thing: CubiclePreviewId }), nul()),
	},
});

/** Normalizes a preview path to always start with `/`. */
export function normalizePreviewPath(raw: string | undefined): string {
	const trimmed = (raw ?? "").trim();
	if (trimmed === "" || trimmed === "/") return "/";
	return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

/** Builds the iframe/browser URL from a Cubicle Preview `browserUrl` (or `url`) and a target `path`. */
export function buildPreviewUrl(baseUrl: string, path: string): string {
	if (baseUrl === "") return "";
	const normalized = normalizePreviewPath(path);
	try {
		const url = new URL(baseUrl);
		if (url.pathname === "/_cubicle/auth") {
			if (normalized !== "/") {
				url.searchParams.set("next", normalized);
			} else {
				url.searchParams.delete("next");
			}
			return url.href;
		}
		return new URL(normalized, url.origin).href;
	} catch {
		return baseUrl;
	}
}

/** Serves `CubiclePreview` and its in-memory session registry on `host`. */
export function servePreview(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(PreviewRegistry, (_params, self) => {
		const sessions = self.document(PreviewSessions);
		return {
			sessions,
			setSession: async ({ thing, baseUrl, problem }, ctx) => {
				await sessions.change(
					thing,
					(draft) => {
						draft.baseUrl = baseUrl;
						draft.problem = problem;
					},
					ctx,
				);
				return null;
			},
			clearSession: async ({ thing }, ctx) => {
				await sessions.retire(thing, ctx);
				return null;
			},
		};
	});

	async function openOrRefresh(thing: CubiclePreviewId, ctx: Ctx): Promise<string> {
		const store = await ctx.get(CubicleStore, {});
		const registry = await ctx.get(PreviewRegistry, {});
		const access = await ctx.get(CubicleAccess, {});
		const stored = await store.previews.get(thing, ctx);
		if (stored === undefined || stored.port === 0) return "";
		try {
			const opened = await access.openPreview({ machine: stored.box, port: stored.port }, ctx);
			const baseUrl = opened.browserUrl ?? opened.url ?? "";
			await registry.setSession({ thing, baseUrl, problem: null }, ctx);
			return buildPreviewUrl(baseUrl, stored.path);
		} catch (error) {
			await registry.setSession({ thing, baseUrl: "", problem: problemOf(error) }, ctx);
			throw error;
		}
	}

	thingServer(host, CubiclePreview, {
		implement: ({ thing, self }) => {
			const store = self.get(CubicleStore, {});
			const registry = self.get(PreviewRegistry, {});
			const stored = store.previews.at(thing);
			const session = registry.sessions.at(thing);
			return {
				box: () => self.derive([stored], ([row]) => row.box),
				port: () => self.derive([stored], ([row]) => row.port),
				path: () => self.derive([stored], ([row]) => row.path),
				url: () => self.derive([stored, session], ([row, sess]) => buildPreviewUrl(sess.baseUrl, row.path)),
				problem: () => self.derive([session], ([sess]) => sess.problem),
				pageTitle: async (_args, ctx) => {
					const row = await store.previews.get(thing, ctx);
					const current = await registry.sessions.get(thing, ctx);
					return row && current?.baseUrl ? previewTitle(current.baseUrl, row.path) : "";
				},
				navigate: async ({ path }, ctx) => {
					const row = await store.previews.get(thing, ctx);
					if (row === undefined) return null;
					await store.setPreview({ thing, preview: { ...row, path: normalizePreviewPath(path) } }, ctx);
					return null;
				},
				refresh: async (_args, ctx) => ({ url: await openOrRefresh(thing, ctx) }),
			};
		},
		making: async ({ thing, input }, ctx) => {
			const store = await ctx.get(CubicleStore, {});
			await store.setPreview(
				{
					thing,
					preview: {
						box: input.box,
						port: input.port,
						path: normalizePreviewPath(input.path),
					},
				},
				ctx,
			);
			await openOrRefresh(thing, ctx);
		},
		deleted: async (thing, ctx) => {
			const registry = await ctx.get(PreviewRegistry, {});
			await registry.clearSession({ thing }, ctx);
			const store = await ctx.get(CubicleStore, {});
			await store.clearPreview({ thing }, ctx);
		},
	});
}

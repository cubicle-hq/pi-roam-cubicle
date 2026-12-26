// `CubiclePreview` kind on the server (`thingServer`):
// manages live browser previews for ports inside a `CubicleBox`, keeping bearer `browserUrl` tokens in memory.
// Agents get the bare `url`; the token link is `browserLink`, which only people's `look` tick gives.
// A person shares the token link publicly until a chosen time; ending a share opens the port again, which rotates the
// token and keeps the URL (PRD D14, R1.32). Shares persist, so one still ends on time after a restart.

import {
	BACKGROUND_CONTEXT,
	type Ctx,
	contribute,
	type FacetHost,
	keyed,
	method,
	nul,
	obj,
	type PiRoamPrincipal,
	Problem,
	reportError,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { CubiclePreview, CubiclePreviewId } from "../contract.ts";
import { boxesPlugin } from "../plugin.ts";
import { fits } from "../shared/fits.ts";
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

/** A preview's public share: when it ends, an ISO time; "" while not shared. */
const PreviewShareDoc = obj({ until: str() });

const PreviewShares = boxesPlugin.document("preview-shares", {
	schema: PreviewShareDoc,
	version: 1,
	keyed: true,
	persist: true,
	initial: () => ({ until: "" }),
	checkpointWhen: () => true,
});

const shareTickMs = 30_000;

const hourMs = 60 * 60_000;

/** Local coordinator for `CubiclePreview` browser URLs and problems (in memory), and public shares (persisted). */
export const PreviewRegistry = boxesPlugin.local("preview-registry", {
	version: 2,
	params: {},
	members: {
		sessions: keyed(PreviewSessionDoc),
		shares: keyed(PreviewShareDoc),
		setSession: method(obj({ thing: CubiclePreviewId, baseUrl: str(), problem: union([Problem, nul()]) }), nul()),
		/** Sets when `thing`'s share ends; "" ends it in the record only. */
		share: method(obj({ thing: CubiclePreviewId, until: str() }), nul()),
		/** Ends every share due by `dueBy`, an ISO time, by opening its port again. */
		endShares: method(obj({ dueBy: str() }), nul()),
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

/** The bare address of `baseUrl` at `path`: its origin, without the token, which only a signed-in org member opens. */
export function barePreviewUrl(baseUrl: string, path: string): string {
	return URL.canParse(baseUrl) ? new URL(normalizePreviewPath(path), new URL(baseUrl).origin).href : "";
}

/** Serves `CubiclePreview`, its session and share registry, and the tick that ends due shares on `host`. */
export function servePreview(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(PreviewRegistry, (_params, self) => {
		const sessions = self.document(PreviewSessions);
		const shares = self.document(PreviewShares);

		// A share that fails to end stays, so the next tick tries again.
		const endShare = (thing: CubiclePreviewId, ctx: Ctx) =>
			openOrRefresh(thing, ctx).catch((error) =>
				reportError(`cubicle: ending preview ${thing}'s public share`, error),
			);

		return {
			sessions,
			shares,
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
			share: async ({ thing, until }, ctx) => {
				await shares.change(thing, (draft) => Object.assign(draft, { until }), ctx);

				return null;
			},
			endShares: async ({ dueBy }, ctx) => {
				const due: CubiclePreviewId[] = [];

				for await (const thing of shares.keys(ctx)) {
					const until = (await shares.get(thing, ctx))?.until ?? "";

					// Shares are keyed by the CubiclePreview thing they belong to.
					if (until !== "" && until <= dueBy && fits(CubiclePreviewId, thing)) {
						due.push(thing);
					}
				}

				for (const thing of due) {
					await endShare(thing, ctx);
				}

				return null;
			},
			clearSession: async ({ thing }, ctx) => {
				// A deleted preview's shared link would otherwise keep working.
				if ((await shares.get(thing, ctx))?.until) {
					await endShare(thing, ctx);
				}

				await sessions.retire(thing, ctx);
				await shares.retire(thing, ctx);

				return null;
			},
		};
	});

	contribute(host, boxesPlugin.id("share-ends"), (self) => {
		const registry = self.get(PreviewRegistry, {});

		const tick = () =>
			registry
				.endShares({ dueBy: new Date().toISOString() }, BACKGROUND_CONTEXT)
				.catch((error) => reportError("cubicle: ending public shares", error));

		self.open(
			async () => setInterval(() => void tick(), shareTickMs),
			(timer) => clearInterval(timer),
		);
	});

	/** Opens `thing`'s port again, minting a new token, which ends its share; answers the bare address. */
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
			await registry.share({ thing, until: "" }, ctx);

			return barePreviewUrl(baseUrl, stored.path);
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
			const shared = registry.shares.at(thing);
			return {
				box: () => self.derive([stored], ([row]) => row.box),
				port: () => self.derive([stored], ([row]) => row.port),
				path: () => self.derive([stored], ([row]) => row.path),
				url: () => self.derive([stored, session], ([row, sess]) => barePreviewUrl(sess.baseUrl, row.path)),
				browserLink: () => self.derive([stored, session], ([row, sess]) => buildPreviewUrl(sess.baseUrl, row.path)),
				sharedUntil: () => self.derive([shared], ([share]) => share.until),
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
				share: async ({ hours }, ctx) => {
					await registry.share({ thing, until: new Date(Date.now() + hours * hourMs).toISOString() }, ctx);

					return null;
				},
				stopSharing: async (_args, ctx) => {
					await openOrRefresh(thing, ctx);

					return null;
				},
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

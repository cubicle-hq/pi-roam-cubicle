// `ForwardCarrier` for `CubicleBox` (`ForwardCarriers`, `@earendil-works/pi-roam/v1/server/ports`):
// maps Pi Roam's port forwards onto Cubicle Previews (`box.previews.create / list / delete`).

import {
	BACKGROUND_CONTEXT,
	type Context,
	type FollowObserver,
	invalid,
	type PiRoamPrincipal,
	type StoreSelf,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import type { Forward, ForwardId, MachineForwards, Opened } from "@earendil-works/pi-roam/v1/ports";
import { type ForwardCarrier, ForwardCarriers, type ForwardOpen } from "@earendil-works/pi-roam/v1/server/ports";
import { CubicleBox, CubicleBoxId } from "../contract.ts";
import { messages } from "../messages.ts";
import { fits } from "../shared/fits.ts";
import { CubicleAccess, type CubicleAccessRef, type PreviewRecord } from "./access.ts";
import { problemOf } from "./problems.ts";

/** Metadata Pi Roam tracks locally for a Cubicle Preview opened through this Pi. */
type LocalMeta = {
	name: string;
	public: boolean;
	opened: Opened;
	browserUrl: string | null;
};

type Followed = {
	value: MachineForwards;
	readonly observers: Set<FollowObserver<unknown>>;
	asked: Promise<void>;
};

const READY: MachineForwards["status"] = { kind: "ready" };
const NOTHING_YET: MachineForwards = { status: READY, forwards: [] };

/**
 * The preview a forward of `port` on `machine` hands out. Opening a preview again rotates its token and ends a share, so
 * a forward that already holds the preview's link reuses the open one.
 */
async function previewFor(
	access: CubicleAccessRef,
	machine: MachineId,
	port: number,
	existing: LocalMeta | undefined,
	context: Context,
) {
	if (!fits(CubicleBoxId, machine)) {
		throw new Error(`cubicle: ${machine} is not a Box`);
	}

	const open = existing?.browserUrl ? await access.listPreviews({ machine }, context) : [];

	return open.find((preview) => preview.port === port) ?? (await access.openPreview({ machine, port }, context));
}

/** ForwardId for a port: `p<port>` (lowercase letters and digits, <=24 chars). */
export function forwardIdForPort(port: number): ForwardId {
	return `p${port}` as ForwardId;
}

/** Parses a `ForwardId` back to its port number, or `undefined` if malformed. */
export function portFromForwardId(id: ForwardId): number | undefined {
	const match = /^p(\d{1,5})$/.exec(id);
	if (match === null) return undefined;
	const port = Number(match[1]);
	return Number.isInteger(port) && port >= 1 && port <= 65_535 ? port : undefined;
}

/** Contributes the `CubicleBox` forward carrier to `ForwardCarriers`. */
export function serveCubicleForwards(object: StoreSelf<PiRoamPrincipal>): void {
	const access = object.get(CubicleAccess, {});
	const carrier = cubicleForwardsCarrier(access);
	object.contribute(ForwardCarriers, [carrier]);
}

/** Creates the `ForwardCarrier` for `CubicleBox` over `access`. */
export function cubicleForwardsCarrier(access: CubicleAccessRef): ForwardCarrier {
	const followed = new Map<MachineId, Followed>();
	// Keyed by `${machine}:${port}` so names, openers, and browserUrls persist across list refreshes.
	const metadata = new Map<string, LocalMeta>();

	const metaKey = (machine: MachineId, port: number) => `${machine}:${port}`;

	const toForward = (machine: MachineId, preview: PreviewRecord): Forward => {
		const meta = metadata.get(metaKey(machine, preview.port));
		const link = preview.browserUrl ?? meta?.browserUrl ?? preview.url;
		const isPublic = meta?.public ?? false;
		return {
			forward: forwardIdForPort(preview.port),
			port: preview.port,
			name: meta?.name ?? "",
			public: isPublic,
			opened: meta?.opened ?? null,
			// Pi's ports tool hands `url` to agents: the bare address, which opens only for signed-in org members.
			url: preview.url,
			publicUrl: isPublic ? link : null,
		};
	};

	const read = async (machine: MachineId, context: Context): Promise<MachineForwards> => {
		try {
			const previews = await access.listPreviews({ machine: machine as CubicleBoxId }, context);
			const forwards = previews.map((preview) => toForward(machine, preview)).sort((a, b) => a.port - b.port);
			return { status: READY, forwards };
		} catch (error) {
			context.abortSignal?.throwIfAborted();
			return { status: { kind: "unavailable", problem: problemOf(error) }, forwards: [] };
		}
	};

	const publish = (machine: MachineId, next: MachineForwards) => {
		const entry = followed.get(machine);
		if (entry === undefined) return;
		entry.value = next;
		const ops = [
			["s", ["status"], next.status],
			["s", ["forwards"], next.forwards],
		] as const;
		const call = { kind: "value", value: next, ops, retired: false } as const;
		for (const observer of entry.observers) observer.advance(call, BACKGROUND_CONTEXT);
	};

	return {
		kind: CubicleBox.name,
		follow: async (machine, observer, context) => {
			let entry = followed.get(machine);
			if (entry === undefined) {
				const made: Followed = { value: NOTHING_YET, observers: new Set(), asked: Promise.resolve() };
				made.asked = read(machine, context).then(
					(value) => {
						made.value = value;
					},
					(error: unknown) => {
						if (followed.get(machine) === made) followed.delete(machine);
						throw error;
					},
				);
				followed.set(machine, made);
				entry = made;
			}
			const kept = entry;
			await kept.asked;
			kept.observers.add(observer);
			return {
				value: kept.value,
				detach: () => {
					kept.observers.delete(observer);
					if (kept.observers.size === 0 && followed.get(machine) === kept) followed.delete(machine);
				},
			};
		},
		read,
		open: async (machine, request: ForwardOpen, context) => {
			// A public forward hands out the token link until a person makes it private, so only a person makes one (PRD D14).
			if (request.public && request.opened.kind === "agent") {
				throw invalid("args", "cubicle: agents can't make a forward public", {
					message: messages.message("agentsNoPublic"),
				});
			}

			const key = metaKey(machine, request.port);
			const existing = metadata.get(key);
			const created = await previewFor(access, machine, request.port, existing, context);
			metadata.set(key, {
				name: request.name ?? existing?.name ?? "",
				public: request.public ?? existing?.public ?? false,
				opened: existing?.opened ?? request.opened,
				browserUrl: created.browserUrl ?? existing?.browserUrl ?? null,
			});
			const forward = toForward(machine, created);
			publish(machine, await read(machine, context));
			return forward;
		},
		setPublic: async (machine, { forward, public: isPublic }, context) => {
			const port = portFromForwardId(forward);
			if (port === undefined) {
				throw invalid("args", `cubicle: unknown forward ${forward}`, {
					message: messages.message("noForward"),
				});
			}
			const previews = await access.listPreviews({ machine: machine as CubicleBoxId }, context);
			const found = previews.find((p) => p.port === port);
			if (found === undefined) {
				throw invalid("args", `cubicle: no preview on port ${port}`, {
					message: messages.message("noForward"),
				});
			}
			const key = metaKey(machine, port);
			const existing = metadata.get(key);
			if (!existing?.browserUrl) {
				if (!isPublic) return toForward(machine, found);
				throw invalid("args", "cubicle: reopen this preview to get a browser link", {
					message: messages.message("reopenPreview"),
				});
			}
			if (existing.public === isPublic) return toForward(machine, found);
			// Rotate the shared token when withdrawing a public link.
			const preview = isPublic
				? found
				: await access.openPreview({ machine: machine as CubicleBoxId, port }, context);
			metadata.set(key, {
				...existing,
				public: isPublic,
				browserUrl: isPublic ? existing.browserUrl : (preview.browserUrl ?? null),
			});
			const updated = toForward(machine, preview);
			publish(machine, await read(machine, context));
			return updated;
		},
		close: async (machine, forward, context) => {
			const port = portFromForwardId(forward);
			if (port === undefined) return;
			await access.closePreview({ machine: machine as CubicleBoxId, port }, context);
			metadata.delete(metaKey(machine, port));
			publish(machine, await read(machine, context));
		},
	};
}

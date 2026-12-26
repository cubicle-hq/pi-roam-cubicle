// The one way the plugin makes a Box (TDD D5): safe to repeat under one make key, and a failed make leaves no Box. Reset
// makes a fresh Box under the same thing. The sweep deletes a made Box only once its label and the plugin's record agree
// (TDD D6), and a Box deleted from its page or replaced by Reset leaves its record emptied the same way. Other plugins'
// listeners hear of each Box made, forked, restored or reset, and may stop its delete (PRD D19).

import { randomUUID } from "node:crypto";
import type { BoxInfo, CreateBoxParams } from "@cubicle-hq/sdk";
import { type Ctx, type Reference, reportError } from "@earendil-works/pi-roam/v1";
import type { BoxEventKind, BoxEventListener, BoxView } from "../contract.server.ts";
import { type BaseImage, CubicleBoxId, type ProjectSettings } from "../contract.ts";
import { fits } from "../shared/fits.ts";
import type { CubicleClient } from "./client.ts";
import { type CubicleStore, madeRecord, type StoredBox, type StoredMade } from "./store.ts";

/** Cubicle pauses a made Box after this long without activity, in case the Pi stops (TDD D9). */
const backstopSeconds = 1800;

type Labels = Record<string, string>;

/** The plugin's record of the Boxes it made, keyed by make key. */
export type MadeRecords = {
	get(key: string): Promise<StoredMade | undefined>;
	set(key: string, made: StoredMade): Promise<void>;
	retire(key: string): Promise<void>;
};

/** The store's made records, read and written under `ctx`. */
export const storedRecords = (store: Reference<typeof CubicleStore>, ctx: Ctx): MadeRecords => ({
	get: (key) => store.made.get(key, ctx),
	set: async (key, made) => {
		await store.setMade({ key, made }, ctx);
	},
	retire: async (key) => {
		await store.clearMade({ key }, ctx);
	},
});

/** What to make: from which snapshot, or from which image when there's none, at which size, with which labels. */
export type MakeSpec = Pick<ProjectSettings, "snapshot" | "size" | "environment"> & {
	key: string;
	labels: Labels;
	image?: BaseImage;
};

export type Make = {
	client: CubicleClient;
	records: MadeRecords;
	/** What the record names besides the Box. */
	record: Pick<StoredMade, "project" | "thing">;
	spec: MakeSpec;
	/** Readies the running Box once it has its Environment, such as handing it the git token; a throw deletes it. */
	prepare?: (boxId: string) => Promise<void>;
	/** Asks Cubicle for a Box carrying `labels`, once none does; creates one from `spec` unless set. */
	create?: (labels: Labels) => Promise<BoxInfo>;
	signal?: AbortSignal | undefined;
};

type Copy = Pick<Make, "client" | "records" | "prepare" | "signal"> & {
	snapshot: string;
	key: string;
	labels: Labels;
	thing: string;
};

/**
 * Makes the Box for `spec.key`, or finds the one an earlier call made. When a step fails once the Box exists, deletes
 * the Box and retires the record, so nothing is left behind (R1.9). Cubicle keeps a key 7 days, so a failed key can't
 * make another Box.
 */
export async function make({ client, records, record, spec, prepare, create, signal }: Make): Promise<BoxInfo> {
	const { key, snapshot, size, environment, image } = spec;
	const labels = { ...spec.labels, "pi-roam-key": key };
	// Reserved before Cubicle answers, so a lost answer still names a Box of ours.
	await records.set(key, madeRecord({ ...record, boxId: "", org: "" }));
	let box = await found(client, labels, signal);

	if (!box && create) {
		box = await create(labels);
	} else if (!box) {
		const params: CreateBoxParams = { size, labels, pauseOnIdleSeconds: backstopSeconds };

		if (snapshot !== "") {
			params.snapshotId = snapshot;
		} else if (image) {
			params.baseImage = image;
		}

		box = await (await client.boxes.create(params, { idempotencyKey: key, signal })).info({ signal });
	}

	await records.set(key, madeRecord({ ...record, boxId: box.id, org: box.org.name }));

	try {
		// A Box from a snapshot starts with no Environment (R1.20); attached first, so `prepare` can restart services.
		const ready = environment === "" ? box : await client.boxes.update(box.id, { environment }, { signal });
		await prepare?.(box.id);

		return ready;
	} catch (error) {
		await client.boxes.delete(box.id, { signal });
		await records.retire(key);
		throw error;
	}
}

/** Makes a Box under `key` from `snapshot`, at its size, with its source Box's Environment and project. */
export async function copy({ snapshot, key, labels, thing, client, records, prepare, signal }: Copy) {
	const from = await client.snapshots.get(snapshot, { signal });
	const source = await client.boxes.get(from.box.id, { signal });
	const project = source.labels["pi-roam-project"] ?? "";
	const copyLabels = { ...labels };

	if (project) {
		copyLabels["pi-roam-project"] = project;
	}

	// A memory snapshot boots only at its source's size (R2.19), and a Box from a snapshot has no Environment (R1.20).
	const spec = { key, snapshot, size: from.size, environment: source.environment ?? "", labels: copyLabels };

	return make({ client, records, record: { project, thing }, spec, prepare, signal });
}

type Fork = Omit<Copy, "snapshot"> & { source: string };

/**
 * Forks Box `source` under `key`, keeping its memory, size, Environment and project, but none of the labels that tie it
 * to a chat, agent or owner, since a fork inherits every label (R2.21); its key label names its own make.
 */
export async function fork({ source, key, labels, thing, client, records, prepare, signal }: Fork) {
	const from = await client.boxes.get(source, { signal });
	const project = from.labels["pi-roam-project"] ?? "";
	const dropped = { "pi-roam-chat": null, "pi-roam-agent": null, "pi-roam-owner": null };
	const spec = { key, snapshot: "", size: from.size, environment: "", labels };
	const options = { idempotencyKey: key, signal };

	const create = async (forkLabels: Labels) =>
		(await client.boxes.fork(source, { labels: { ...dropped, ...forkLabels } }, options)).info({ signal });

	return make({ client, records, record: { project, thing }, spec, create, prepare, signal });
}

type Reset = Make & {
	/** The make key and record of the Box Reset replaces. */
	old: { key: string; record: StoredMade };
	/** Puts the new Box under the thing, before the old one goes. */
	swap: (box: BoxInfo) => Promise<void>;
};

/**
 * Swaps a fresh Box in for `old`'s under the same thing, since Cubicle restores a snapshot only onto its own Box (R1.25):
 * makes it under `spec.key`, swaps it in, then deletes the old Box and empties its record. A failed make keeps the old
 * Box, and the new key's record stays reserved for the thing, so a chat stays on its Box and the next Reset takes
 * another key. A failed delete keeps the old record, so the sweep deletes that Box once it's unused.
 */
export async function reset({ old, swap, ...next }: Reset): Promise<BoxInfo> {
	const { client, records, record, spec, signal } = next;
	let box: BoxInfo;

	try {
		box = await make(next);
	} catch (error) {
		await records.set(spec.key, madeRecord({ ...record, boxId: "", org: "" }));
		throw error;
	}

	await swap(box);
	await client.boxes.delete(old.record.boxId, { signal }).then(
		() => records.set(old.key, unmade(old.record)),
		(error) => reportError(`cubicle: deleting box ${old.record.boxId} after a reset`, error),
	);

	return box;
}

/** The make key after `key`: a chat's next attempt, so its keys stay gapless (chats.ts counts them), else a new key. */
export function nextKey(key: string) {
	const chat = /^(chat-.+)-(\d+)$/.exec(key);

	return chat ? `${chat[1]}-${Number(chat[2]) + 1}` : `reset-${randomUUID()}`;
}

type Deleting = Pick<Make, "client" | "records"> & { installId: string; listeners?: readonly BoxEventListener[] };

/**
 * Deletes `box` if its `pi-roam-made` label names this Pi (`installId`) and the record under its make key names it:
 * once a chat is deleted, only the record proves the plugin made the Box (R2.33). Keeps the record, emptied like a
 * failed make's, so the chat's next make takes its next key. A listener's throw before the delete stops it. Answers
 * whether it deleted.
 */
export async function deleteMade(
	{ client, records, installId, listeners = [] }: Deleting,
	box: BoxInfo,
	signal?: AbortSignal,
) {
	const key = box.labels["pi-roam-key"];
	const record = key ? await records.get(key) : undefined;

	if (!key || box.labels["pi-roam-made"] !== installId || record?.boxId !== box.id) {
		return false;
	}

	// Narrows the record's thing to a CubicleBox ID, which every string passes.
	if (fits(CubicleBoxId, record.thing)) {
		const { id: boxId, name, state, size } = box;
		await askedBeforeDelete(listeners, { box: record.thing, boxId, name, state, size });
	}

	await client.boxes.delete(box.id, { signal });
	await records.set(key, unmade(record));

	return true;
}

/** `record` once its Box is gone: kept, so the chat's next make takes its next key, as Cubicle keeps a used key 7 days. */
export const unmade = (record: StoredMade): StoredMade => ({ ...record, boxId: "", org: "", thing: "" });

/** Thing `box`'s Box as other plugins see it, from the store's record of it. */
export const boxView = (box: CubicleBoxId, stored: StoredBox): BoxView => ({
	box,
	boxId: stored.boxId,
	name: stored.boxName,
	state: stored.boxState,
	size: stored.size,
});

/** Tells each listener that `kind` happened to `box`; a listener's throw is only reported, as the Box is already there. */
export async function told(listeners: readonly BoxEventListener[], kind: BoxEventKind, box: BoxView) {
	for (const listener of listeners) {
		await listener
			.after?.({ kind, box })
			.catch((error) => reportError(`cubicle: a listener of box ${box.boxId} being ${kind}`, error));
	}
}

/** Asks each listener before `box` is deleted; the first throw stops the delete (R2.20). */
export async function askedBeforeDelete(listeners: readonly BoxEventListener[], box: BoxView) {
	for (const listener of listeners) {
		await listener.beforeDelete?.(box);
	}
}

/** The Box carrying all of `labels`, unless Cubicle is deleting it. */
async function found(client: CubicleClient, labels: Labels, signal?: AbortSignal) {
	for await (const box of client.boxes.list({ labels, signal })) {
		if (box.state !== "deleting") {
			return box;
		}
	}

	return undefined;
}

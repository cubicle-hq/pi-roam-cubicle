// The agents' ledger (PRD D16, TDD D21): a chat's agents make at most 3 Boxes, up to Default size. The made records are
// the ledger: a record keyed agent-<session>-<call> holds a slot from its reservation until its make fails (retired) or
// its Box goes (emptied). A chat's reservations take turns, so parallel makes can't all pass the count (R2.27), and the
// key is Cubicle's idempotency key, so a rerun of a call gets its Box back (R2.28).

import { invalid } from "@earendil-works/pi-roam/v1";
import { type BaseImage, type BoxSize, SIZES } from "../contract.ts";
import { type Make, make } from "./boxes.ts";
import { madeRecord } from "./store.ts";

const agentBoxLimit = 3;

const largestSize = "default";

const limitReached = `cubicle: a chat's agents make at most ${agentBoxLimit} Boxes; ask the person to delete one`;

type AgentMake = Pick<Make, "client" | "records" | "signal"> & {
	session: string;
	/** The tool call asking, so a rerun of it makes nothing new. */
	call: string;
	thing: string;
	size: BoxSize;
	image: BaseImage;
	environment: string;
	labels: Record<string, string>;
	/** Every make key the records hold. */
	keys: () => Promise<string[]>;
};

/** Makes agents' Boxes; one per server, as it keeps each chat's turn. */
export function agentLedger() {
	const turns = new Map<string, Promise<unknown>>();

	/** Reserves `key` for `thing`, unless the chat's other records hold every slot. */
	async function reserve({ session, thing, records, keys }: AgentMake, key: string) {
		let held = 0;

		for (const other of await keys()) {
			if (other !== key && other.startsWith(`agent-${session}-`) && (await records.get(other))?.thing) {
				held++;
			}
		}

		if (held >= agentBoxLimit) {
			throw invalid("args", limitReached);
		}

		await records.set(key, madeRecord({ boxId: "", org: "", project: "", thing }));
	}

	return async function makeForAgent(asked: AgentMake) {
		const { session, call, thing, size, image, environment, client, records, signal } = asked;

		if (SIZES.indexOf(size) > SIZES.indexOf(largestSize)) {
			throw invalid("args", `cubicle: an agent makes Boxes up to ${largestSize} size, not ${size}`);
		}

		const key = `agent-${session}-${call}`;
		const turn = (turns.get(session) ?? Promise.resolve()).then(() => reserve(asked, key));
		const settled = turn.catch(() => undefined);
		turns.set(session, settled);
		void settled.then(() => turns.get(session) === settled && turns.delete(session));
		await turn;

		const spec = {
			key,
			snapshot: "",
			image,
			size,
			environment,
			labels: { ...asked.labels, "pi-roam-agent": session },
		};

		try {
			return await make({ client, records, record: { project: "", thing }, spec, signal });
		} catch (error) {
			// A refused create frees its slot; make retires the key of a Box it deleted itself.
			if ((await records.get(key))?.boxId === "") {
				await records.retire(key);
			}

			throw error;
		}
	};
}

// Live agents' ledger: four makes from one chat at once give three Boxes at Cubicle and one refusal. live.ts deletes
// this run's Boxes when the file ends.

import assert from "node:assert/strict";
import { test } from "node:test";
import { agentLedger } from "../../src/server/ledger.ts";
import type { StoredMade } from "../../src/server/store.ts";
import { cubicle, liveLabels, liveRun } from "./live.ts";

const saved = new Map<string, StoredMade>();

const records = {
	get: async (key: string) => saved.get(key),
	set: async (key: string, made: StoredMade) => void saved.set(key, made),
	retire: async (key: string) => void saved.delete(key),
};

test("given four makes from one chat at once, Cubicle holds three Boxes of that chat and the fourth is refused", async () => {
	const session = `${liveRun}-chat`;
	const makeForAgent = agentLedger();
	// Model tool call IDs hold underscores, so the keys and labels here do too.
	const calls = ["toolu_live_1", "toolu_live_2", "toolu_live_3", "toolu_live_4"];
	const spec = { session, size: "small", image: "debian-cloud", environment: "", labels: liveLabels } as const;
	const keys = async () => [...saved.keys()];

	const settled = await Promise.allSettled(
		calls.map((call) => makeForAgent({ ...spec, call, thing: `thing-${call}`, keys, client: cubicle, records })),
	);

	const atCubicle: string[] = [];

	for await (const box of cubicle.boxes.list({ labels: { ...liveLabels, "pi-roam-agent": session } })) {
		atCubicle.push(box.labels["pi-roam-key"] ?? "");
	}

	const firstThreeKeys = [
		`agent-${session}-toolu_live_1`,
		`agent-${session}-toolu_live_2`,
		`agent-${session}-toolu_live_3`,
	];

	assert.deepEqual(
		{ statuses: settled.map(({ status }) => status), atCubicle: atCubicle.sort() },
		{ statuses: ["fulfilled", "fulfilled", "fulfilled", "rejected"], atCubicle: firstThreeKeys },
	);
});

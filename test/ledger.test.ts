// The agents' ledger against a fake Cubicle: a chat's agents hold at most 3 Boxes, up to Default size, even when their
// makes run at once; a rerun of one tool call gets that call's Box back, and a deleted Box frees its slot.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Cubicle } from "@cubicle-hq/sdk";
import { compareText } from "@earendil-works/pi-roam/v1";
import type { BoxSize } from "../src/contract.ts";
import { unmade } from "../src/server/boxes.ts";
import { agentLedger } from "../src/server/ledger.ts";
import type { StoredMade } from "../src/server/store.ts";
import { fakeCubicle } from "./fake-cubicle.ts";

const org = "acme";

const connection = { id: "connection-1", applicationId: "pi-roam", org: { name: org }, permissions: ["boxes:write"] };

const session = "session-1";

const madeLabels = { "pi-roam": "true", "pi-roam-made": "install-1" };

// Polls every 10 ms, so waits for a Box don't take the SDK's default second.
const fastPollMs = 10;

let cubicle: Awaited<ReturnType<typeof fakeCubicle>> | undefined;

afterEach(() => cubicle?.close());

/** A fake Cubicle, the records kept in a map, and one ledger making Boxes for `session`'s agent. */
async function setUp() {
	cubicle = await fakeCubicle({ connection });
	const client = new Cubicle({ apiUrl: cubicle.url, apiKey: cubicle.apiKey, org, pollIntervalMs: fastPollMs });
	const saved = new Map<string, StoredMade>();

	const records = {
		get: async (key: string) => saved.get(key),
		set: async (key: string, made: StoredMade) => void saved.set(key, made),
		retire: async (key: string) => void saved.delete(key),
	};

	const makeForAgent = agentLedger();

	const makeFromCall = ({ call, size = "small" }: { call: string; size?: BoxSize }) =>
		makeForAgent({
			session,
			call,
			thing: `box-thing-of-${call}`,
			size,
			image: "debian-cloud",
			environment: "",
			labels: madeLabels,
			keys: async () => [...saved.keys()],
			client,
			records,
		});

	return { fake: cubicle, saved, makeFromCall };
}

test("given four makes from one chat at once, the first three reserved get Boxes and the fourth is refused", async () => {
	const { fake, makeFromCall } = await setUp();
	const calls = ["call-1", "call-2", "call-3", "call-4"];

	const [, , , fourth] = await Promise.allSettled(calls.map((call) => makeFromCall({ call })));
	const madeKeys = fake.boxes.flatMap((box) => box.labels?.["pi-roam-key"] ?? []).sort(compareText);

	assert.deepEqual(madeKeys, ["agent-session-1-call-1", "agent-session-1-call-2", "agent-session-1-call-3"]);
	assert.equal(fourth?.status, "rejected");
});

test("given a rerun of the same tool call, the same Box comes back and Cubicle holds one", async () => {
	const { fake, makeFromCall } = await setUp();

	const first = await makeFromCall({ call: "call-1" });
	const rerun = await makeFromCall({ call: "call-1" });

	assert.deepEqual({ rerun: rerun.id, boxes: fake.boxes.length }, { rerun: first.id, boxes: 1 });
});

test("given three Boxes and one deleted from its page, the chat's agent may make one more", async () => {
	const { fake, saved, makeFromCall } = await setUp();

	for (const call of ["call-1", "call-2", "call-3"]) {
		await makeFromCall({ call });
	}

	const deletedKey = `agent-${session}-call-2`;
	const deletedRecord = saved.get(deletedKey);

	if (deletedRecord) {
		saved.set(deletedKey, unmade(deletedRecord));
	}

	await makeFromCall({ call: "call-4" });

	assert.equal(fake.boxes.length, 4);
});

test("given a Large Box asked for, the make is refused before Cubicle and no slot is held", async () => {
	const { fake, saved, makeFromCall } = await setUp();

	await assert.rejects(makeFromCall({ call: "call-1", size: "large" }), /up to default size, not large/);

	assert.deepEqual({ boxes: fake.boxes.length, records: saved.size }, { boxes: 0, records: 0 });
});

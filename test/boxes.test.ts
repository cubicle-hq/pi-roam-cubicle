// Making a Box from the project snapshot: the same key gives one Box, and a step that fails after it leaves none.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Cubicle } from "@cubicle-hq/sdk";
import { make } from "../src/server/boxes.ts";
import type { StoredMade } from "../src/server/store.ts";
import { type FakeBox, fakeCubicle } from "./fake-cubicle.ts";

const org = "acme";

const connection = { id: "connection-1", applicationId: "pi-roam", org: { name: org }, permissions: ["boxes:write"] };

const projectSnapshot = "snapshot-of-checkout";

const makeKey = "chat-session-1-1";

const madeLabels = { "pi-roam": "true", "pi-roam-made": "install-1", "pi-roam-project": "checkout" };

const labelsWithKey = { ...madeLabels, "pi-roam-key": makeKey };

const recordOfBoxThing = { project: "checkout", thing: "box-thing-1" };

const agentEnvironment = "agent";

// Polls every 10 ms, so waits for a Box don't take the SDK's default second.
const fastPollMs = 10;

let cubicle: Awaited<ReturnType<typeof fakeCubicle>> | undefined;

afterEach(() => cubicle?.close());

/** A fake holding `boxes` and the agent Environment, the records kept in a map, and a make of `makeKey` against both. */
async function setUp({ boxes = [] }: { boxes?: FakeBox[] }) {
	cubicle = await fakeCubicle({ connection, boxes, environments: [agentEnvironment] });
	const client = new Cubicle({ apiUrl: cubicle.url, apiKey: cubicle.apiKey, org, pollIntervalMs: fastPollMs });
	const saved = new Map<string, StoredMade>();

	const records = {
		get: async (key: string) => saved.get(key),
		set: async (key: string, made: StoredMade) => {
			saved.set(key, made);
		},
		retire: async (key: string) => {
			saved.delete(key);
		},
	};

	const makeFromSnapshot = ({ environment }: { environment: string }) => {
		const spec = { key: makeKey, snapshot: projectSnapshot, size: "small", environment, labels: madeLabels } as const;

		return make({ client, records, record: recordOfBoxThing, spec });
	};

	return { fake: cubicle, saved, makeFromSnapshot };
}

test("given two makes of one key at once, Cubicle holds one Box from the snapshot, with the backstop and its Environment", async () => {
	const { fake, saved, makeFromSnapshot } = await setUp({});

	const both = await Promise.all([
		makeFromSnapshot({ environment: agentEnvironment }),
		makeFromSnapshot({ environment: agentEnvironment }),
	]);

	const [box] = fake.boxes;
	const madeBox = { id: box?.id, environment: agentEnvironment };

	assert.equal(fake.boxes.length, 1);
	assert.deepEqual(
		{ snapshotId: box?.snapshotId, pauseOnIdleSeconds: box?.pauseOnIdleSeconds, labels: box?.labels },
		{ snapshotId: projectSnapshot, pauseOnIdleSeconds: 1800, labels: labelsWithKey },
	);
	assert.deepEqual(
		both.map(({ id, environment }) => ({ id, environment })),
		[madeBox, madeBox],
	);
	assert.deepEqual(saved.get(makeKey), {
		...recordOfBoxThing,
		boxId: box?.id,
		org,
		lastUsedAt: "",
		chatDeletedAt: "",
		keep: false,
	});
});

test("given a Box an earlier make of the key left labelled, make returns it and creates none", async () => {
	// A UUID, since the SDK reads any other reference as a Box name in the org.
	const earlier = { id: "11111111-1111-4111-8111-111111111111", name: "earlier", size: "small", state: "running" };
	const { fake, makeFromSnapshot } = await setUp({ boxes: [{ ...earlier, labels: labelsWithKey }] });

	const made = await makeFromSnapshot({ environment: "" });

	assert.deepEqual({ id: made.id, created: fake.made }, { id: earlier.id, created: [] });
});

test("given an Environment Cubicle doesn't have, make throws, deletes the Box it made and retires the record", async () => {
	const { fake, saved, makeFromSnapshot } = await setUp({});

	await assert.rejects(makeFromSnapshot({ environment: "missing" }), /environment not found/);

	assert.equal(fake.made.length, 1);
	assert.deepEqual({ boxes: fake.boxes, records: [...saved.keys()] }, { boxes: [], records: [] });
});

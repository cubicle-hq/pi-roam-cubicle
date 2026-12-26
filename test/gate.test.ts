// The wake gate: a paused Box starts only within 2 minutes of a person's or agent's intent, and never after a pause.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Cubicle } from "@cubicle-hq/sdk";
import { wakeGate } from "../src/server/gate.ts";
import { fakeCubicle } from "./fake-cubicle.ts";

const org = "acme";

const connection = { id: "connection-1", applicationId: "pi-roam", org: { name: org }, permissions: ["boxes:write"] };

// A UUID, since the SDK reads any other reference as a Box name in the org.
const boxId = "22222222-2222-4222-8222-222222222222";

const oneMinute = 60_000;

const threeMinutes = 3 * oneMinute;

let cubicle: Awaited<ReturnType<typeof fakeCubicle>> | undefined;

afterEach(() => cubicle?.close());

/** A gate on a fake clock, and a client of a fake Cubicle holding one Box in `state`. */
async function gateBeforeBox({ state }: { state: string }) {
	cubicle = await fakeCubicle({ connection, boxes: [{ id: boxId, name: "chat-box", size: "small", state }] });
	const clock = { now: 0 };
	const gate = wakeGate(() => clock.now);
	const client = new Cubicle({ apiUrl: cubicle.url, apiKey: cubicle.apiKey, org, pollIntervalMs: 10 });
	const admit = async () => (await gate.admit(client, boxId)).state;

	return { fake: cubicle, clock, gate, admit };
}

test("given a paused Box and no intent, admit refuses, and Cubicle sees no start", async () => {
	const { fake, admit } = await gateBeforeBox({ state: "paused" });

	await assert.rejects(admit(), /is paused and nobody asked to wake it/);
	assert.deepEqual(fake.starts, []);
});

test("given a paused Box and an intent one minute old, admit starts it and answers running", async () => {
	const { fake, clock, gate, admit } = await gateBeforeBox({ state: "paused" });
	gate.intent(boxId);
	clock.now += oneMinute;

	assert.equal(await admit(), "running");
	assert.deepEqual(fake.starts, [boxId]);
});

test("given an intent three minutes old, admit refuses the paused Box", async () => {
	const { fake, clock, gate, admit } = await gateBeforeBox({ state: "paused" });
	gate.intent(boxId);
	clock.now += threeMinutes;

	await assert.rejects(admit(), /nobody asked to wake it/);
	assert.deepEqual(fake.starts, []);
});

test("given a pause after the intent, admit refuses, so a reconnect can't undo the pause", async () => {
	const { fake, gate, admit } = await gateBeforeBox({ state: "paused" });
	gate.intent(boxId);
	gate.paused(boxId);

	await assert.rejects(admit(), /nobody asked to wake it/);
	assert.deepEqual(fake.starts, []);
});

test("given the loop last saw the Box paused, admit refuses from that state without reading Cubicle", async () => {
	const { fake, gate, admit } = await gateBeforeBox({ state: "running" });
	gate.saw(boxId, "paused");

	await assert.rejects(admit(), /is paused and nobody asked to wake it/);
	assert.deepEqual(fake.starts, []);
});

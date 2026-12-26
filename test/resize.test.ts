// Change size: resize asks Cubicle for the new size, and waits only for a running Box to boot again.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Cubicle } from "@cubicle-hq/sdk";
import { resize } from "../src/server/api.ts";
import { fakeCubicle } from "./fake-cubicle.ts";

const org = "acme";

const connection = { id: "connection-1", applicationId: "pi-roam", org: { name: org }, permissions: ["boxes:write"] };

// A UUID, since the SDK reads any other reference as a Box name in the org.
const boxId = "11111111-1111-4111-8111-111111111111";

let cubicle: Awaited<ReturnType<typeof fakeCubicle>> | undefined;

afterEach(() => cubicle?.close());

async function resizeSmallBoxToDefault({ state }: { state: string }) {
	cubicle = await fakeCubicle({ connection, boxes: [{ id: boxId, name: "dev", size: "small", state }] });
	const key = { apiUrl: cubicle.url, apiKey: cubicle.apiKey };
	const resized = await resize(new Cubicle({ ...key, org, pollIntervalMs: 10 }), key, { boxId, size: "default" });

	return { size: resized.size, state: resized.state };
}

test("given a running small Box, resize returns it running again at default", async () => {
	assert.deepEqual(await resizeSmallBoxToDefault({ state: "running" }), { size: "default", state: "running" });
});

test("given a paused small Box, resize returns it still paused at default without waiting for a boot", async () => {
	assert.deepEqual(await resizeSmallBoxToDefault({ state: "paused" }), { size: "default", state: "paused" });
});

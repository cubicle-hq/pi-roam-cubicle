// Live Change size: Cubicle resizes a running Box in place, and it runs at the new size within a minute.

import assert from "node:assert/strict";
import { test } from "node:test";
import { resize } from "../../src/server/api.ts";
import { cubicle, liveKey, liveLabels } from "./live.ts";

test("given a running small Box, resize to default has it running as default within 60 s, same ID", async () => {
	const debianServerImage = "debian-cloud";
	const resizeLimitMs = 60_000;
	const made = await cubicle.boxes.create({ size: "small", baseImage: debianServerImage, labels: liveLabels });
	// live.ts deletes this run's Boxes when the file ends.
	const resizeStartedAt = Date.now();

	const resized = await resize(cubicle, liveKey, { boxId: made.id, size: "default" });

	assert.ok(Date.now() - resizeStartedAt < resizeLimitMs);
	assert.deepEqual([resized.id, resized.state, resized.size], [made.id, "running", "default"]);
});

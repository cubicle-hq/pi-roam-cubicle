// Live smoke test: the org API key can make a Box and delete it again.

import assert from "node:assert/strict";
import { test } from "node:test";
import { cubicle, liveBoxes, liveLabelKey, liveLabels, liveRun } from "./live.ts";

test("given an org API key, a small labelled Box runs after create and is gone after delete", async () => {
	const smallestSize = "small";
	const debianServerImage = "debian-cloud";
	const made = await cubicle.boxes.create({ size: smallestSize, baseImage: debianServerImage, labels: liveLabels });
	const afterCreate = await cubicle.boxes.get(made.id);

	assert.equal(afterCreate.state, "running");
	assert.equal(afterCreate.size, smallestSize);
	assert.equal(afterCreate.labels[liveLabelKey], liveRun);

	await cubicle.boxes.delete(made.id);

	assert.deepEqual(await liveBoxes(), []);
});

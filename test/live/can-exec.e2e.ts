// Live canExec: the live suite's org API key may use Cubicle's commands API, so its jobs take the commands transport.

import assert from "node:assert/strict";
import { test } from "node:test";
import { canExec } from "../../src/server/api.ts";
import { emptyAccount } from "../../src/server/store.ts";
import { cubicle, liveRun } from "./live.ts";

test("given the live suite's write org API key, canExec reads true", async () => {
	const orgKeyAccount = { ...emptyAccount(), apiKeyToken: liveRun, revision: 1 };

	assert.equal(await canExec(cubicle, orgKeyAccount), true);
});

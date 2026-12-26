// Live Delete: a Box attached in a real Pi Roam server, deleted from its page, is gone at Cubicle and in Pi Roam.

import assert from "node:assert/strict";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, lit, obj, until, Workspace } from "@earendil-works/pi-roam/v1";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { ids, owner, testServer } from "@earendil-works/pi-roam/v1/testing";
import { CubicleAccount, CubicleBox } from "../../src/contract.ts";
import { CubicleStore } from "../../src/server/store.ts";
import { fits } from "../../src/shared/fits.ts";
import { cubicle, liveKey, liveLabels } from "./live.ts";

/** The SDK's 404. */
const NotFound = obj({ name: lit("CubicleApiError"), status: lit(404) }, { open: true });

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** The plugin as a Pi loads it: its files and its runtime dependencies, without the test's own Pi Roam. */
async function stagePlugin() {
	const dir = await mkdtemp(join(tmpdir(), "cubicle-live-delete-"));

	for (const entry of await readdir(ROOT)) {
		if (entry === "node_modules" || entry === "test" || entry.startsWith(".")) {
			continue;
		}

		await cp(join(ROOT, entry), join(dir, entry), { recursive: true });
	}

	for (const dependency of ["@cubicle-hq", "yaml"]) {
		await cp(join(ROOT, "node_modules", dependency), join(dir, "node_modules", dependency), { recursive: true });
	}

	return dir;
}

/** Cubicle's state for Box `id`, or "gone" once it answers 404. */
const stateOf = (id: string) =>
	cubicle.boxes.get(id).then(
		(box) => box.state,
		(error) => {
			if (fits(NotFound, error)) {
				return "gone";
			}

			throw error;
		},
	);

// live.ts deletes this run's Boxes when the file ends, should the test fail before its Delete.
test("given a Box attached at Pi, Delete on its page leaves no Box at Cubicle and no machine in Pi Roam", async (t) => {
	// Carries pi-roam already, so attaching doesn't replace the labels live.ts cleans up by.
	const box = await cubicle.boxes.create({ size: "small", labels: { ...liveLabels, "pi-roam": "true" } });
	const staged = await stagePlugin();
	const server = await testServer({ plugins: [staged] }, ctx);

	try {
		const principal = await owner(server, ctx);

		const machineName = await server.host.root(
			async (c) => {
				const pi = await (await c.get(Things, {})).pi({}, c);
				// The API key goes into Pi's file vault, which seeds after the server starts.
				await until((await c.get(OneThing, { kind: FileVaultKind.name })).thing, (v) => v !== "", c);

				const account = ids.thing(
					(await (await c.get(CubicleStore, {})).meta.get("default", c))?.activeAccount ?? "",
					CubicleAccount,
				);

				const { configure } = await c.get(CubicleAccount.contract, { workspace: pi, thing: account });
				const { makeThing } = await c.get(Workspace, { workspace: pi });
				assert.ok(configure && makeThing);
				await configure({ apiKey: liveKey.apiKey }, c);
				const input = { kind: CubicleBox.name, name: "Live Box", input: { mode: "attach", boxRef: box.id } };
				const thing = ids.thing((await makeThing(input, c)).thing, CubicleBox);
				const { deleteRemote } = await c.get(CubicleBox.contract, { workspace: pi, thing });
				assert.ok(deleteRemote);

				await deleteRemote({}, c);

				return (await c.get(Things, {})).nameOf({ thing }, c);
			},
			ctx,
			{ principal },
		);

		const state = await stateOf(box.id);
		t.diagnostic(`Cubicle reads ${state}; Pi Roam names the machine ${machineName}`);

		assert.deepEqual(
			{ machineName, cubicleGone: state === "gone" || state === "deleting" },
			{ machineName: null, cubicleGone: true },
		);
	} finally {
		await server.close(ctx);
		await rm(staged, { recursive: true, force: true });
	}
});

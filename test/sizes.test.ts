// Sizes and images come from Cubicle, with no prices, and mark the sizes the org's plan leaves out (PRD D11).

import assert from "node:assert/strict";
import { test } from "node:test";
import { Cubicle } from "@cubicle-hq/sdk";
import { boxOptions } from "../src/server/api.ts";
import { fakeCubicle } from "./fake-cubicle.ts";

const org = "acme";

const connection = { id: "connection-1", applicationId: "pi-roam", org: { name: org }, permissions: ["boxes:read"] };

test("given a pay-as-you-go org, large reads as not allowed, and a size the contract lacks is left out", async () => {
	const small = { id: "small", vcpus: 2, memoryMiB: 4096, diskGiB: 40 };
	const large = { id: "large", vcpus: 8, memoryMiB: 16384, diskGiB: 80 };
	const sizeNewToCubicle = { id: "huge", vcpus: 64, memoryMiB: 131072, diskGiB: 640 };
	const payg = { allowedBoxSizes: ["small", "default"] };
	const cubicle = await fakeCubicle({ connection, sizes: [small, large, sizeNewToCubicle], ...payg });

	const options = await boxOptions(new Cubicle({ apiUrl: cubicle.url, apiKey: cubicle.apiKey, org }), org);
	await cubicle.close();

	assert.deepEqual(options, {
		sizes: [
			{ id: "small", vcpus: 2, memoryMiB: 4096, diskGiB: 40, allowed: true },
			{ id: "large", vcpus: 8, memoryMiB: 16384, diskGiB: 80, allowed: false },
		],
		images: [{ id: "debian-cloud", name: "Debian server", available: true }],
	});
});

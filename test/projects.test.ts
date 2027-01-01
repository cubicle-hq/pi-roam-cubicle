import assert from "node:assert/strict";
import { it } from "node:test";
import type { ProjectEdit, ProxyRule } from "../src/contract.ts";
import type { CubicleClient } from "../src/server/client.ts";
import { publishProject } from "../src/server/projects.ts";
import { boxDashboardUrl } from "../src/shared/controller.ts";
import { parseEnv } from "../src/shared/projects.ts";

it("parses literal dotenv entries without shell evaluation, duplicates or partial imports", () => {
	assert.deepEqual(
		[...parseEnv('# comment\r\nexport KEY="a=b#c"\r\nNEXT=test # accepted')],
		[
			["KEY", "a=b#c"],
			["NEXT", "test"],
		],
	);
	for (const malformed of [
		"KEY=test\nKEY=other",
		"KEY=$(id)",
		"A=test\nBAD",
		"KEY=\u0000",
		"KEY=$HOME",
		"__proto__=x",
	])
		assert.throws(() => parseEnv(malformed));
});

it("limits Pi provider transfers to the offered policy and clears transient bytes even on rejection", async () => {
	const rule: ProxyRule = {
		name: "TOKEN",
		mode: "reference",
		auth: "bearer",
		hosts: ["api.example.com"],
		methods: [],
		paths: [],
	};
	const bytes = new TextEncoder().encode("test-provider-value");
	const source = {
		rule,
		provide: async (target: unknown) => {
			assert.deepEqual(target, { endpoint: "https://controller.example.com", org: "test", project: "pi-test" });
			return bytes;
		},
	};
	const sources = new Map([["plugin/TOKEN", source]]);
	const args: ProjectEdit = {
		project: "pi-test",
		org: "test",
		endpoint: "https://controller.example.com",
		create: false,
		changes: [{ rule, input: { source: "plugin/TOKEN" } }],
	};
	let calls = 0;
	const client = {
		environments: {
			update: async (_name: string, body: unknown) => {
				calls++;
				assert.match(JSON.stringify(body), /test-provider-value/);
				throw new Error("test-provider-value");
			},
		},
	} as unknown as CubicleClient;
	await assert.rejects(
		publishProject(
			client,
			{ ...args, changes: [{ rule: { ...rule, hosts: ["other.example.com"] }, input: { source: "plugin/TOKEN" } }] },
			sources,
		),
	);
	assert.ok(bytes.some(Boolean));
	assert.equal(calls, 0);
	await assert.rejects(publishProject(client, args, sources), (e) => !String(e).includes("test-provider-value"));
	assert.equal(calls, 1);
	assert.ok(bytes.every((b) => b === 0));
});

it("links staging Boxes to the matching dashboard and skips unknown controllers", () => {
	assert.equal(
		boxDashboardUrl("https://controller-staging.tail123.ts.net/", "studio", "test-id"),
		"https://dashboard-staging.tail123.ts.net/boxes?org=studio&box=test-id",
	);
	assert.equal(boxDashboardUrl("https://controller.example.com", "studio", "test-id"), undefined);
});

// A project's plain variables on a Box, and a deleted project's snapshot and Environment, against a fake Cubicle.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Cubicle } from "@cubicle-hq/sdk";
import { writeVariables } from "../src/server/on-box.ts";
import { forgetProject } from "../src/server/project.ts";
import { commandsRunner } from "../src/server/runner.ts";
import { fakeCubicle } from "./fake-cubicle.ts";

const org = "acme";

const connection = { id: "connection-1", applicationId: "pi-roam", org: { name: org }, permissions: [] };

const projectSnapshot = { id: "snapshot-of-hello-world", name: "pi-roam-project", includeMemory: false };

const projectEnvironment = "hello-world";

const chatBox = { id: "7d3e1c2a-5b6f-4c8d-9e0f-1a2b3c4d5e6f", name: "chat-box", size: "small", state: "running" };

let cubicle: Awaited<ReturnType<typeof fakeCubicle>> | undefined;

afterEach(() => cubicle?.close());

/** A fake holding a chat Box, the project snapshot and its Environment; a client for it; and the project's forget. */
async function setUp() {
	const snapshots = [{ ...projectSnapshot }];
	cubicle = await fakeCubicle({
		connection,
		boxes: [{ ...chatBox }],
		snapshots,
		environments: [projectEnvironment],
	});
	const client = new Cubicle({ apiUrl: cubicle.url, apiKey: cubicle.apiKey, org });
	const project = { snapshot: projectSnapshot.id, environment: projectEnvironment };
	const forget = ({ boxesLeft }: { boxesLeft: number }) => forgetProject({ client, project, boxesLeft });

	return { fake: cubicle, client, forget };
}

test("given a deleted project with one chat Box left, forgetting deletes its snapshot, keeps its Environment and throws", async () => {
	const { fake, forget } = await setUp();

	await assert.rejects(forget({ boxesLeft: 1 }), /Environment hello-world waits for 1 Boxes to go/);

	const left = { snapshots: fake.snapshots, environments: fake.environments };
	assert.deepEqual(left, { snapshots: [], environments: [projectEnvironment] });
});

test("given a deleted project with no Box left, forgetting twice deletes its snapshot and Environment and passes", async () => {
	const { fake, forget } = await setUp();

	await forget({ boxesLeft: 0 });
	await forget({ boxesLeft: 0 });

	assert.deepEqual(
		{ snapshots: fake.snapshots, environments: fake.environments },
		{ snapshots: [], environments: [] },
	);
});

test("given a value with a quote and a space, the variables reach the Box quoted on stdin, never in the command's argv", async () => {
	const { fake, client } = await setUp();
	const valueAsTheShellQuotesIt = "'it'\\''s here'";

	await writeVariables(commandsRunner(client), chatBox.id, [{ name: "GREETING", value: "it's here" }]);

	const [command = []] = fake.commands;
	const stdinFiles = [...fake.files.values()];
	assert.deepEqual(stdinFiles, ["GREETING='it'\\''s here'\n"]);
	assert.equal(command.join(" ").includes(valueAsTheShellQuotesIt), false);
	assert.match(command.join(" "), /systemctl restart cubicle-pi.target/);
});

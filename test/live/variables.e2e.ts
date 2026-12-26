// Live variables and project delete: a running service reads a variable written after it started, as a login shell
// does, while no command Cubicle records holds its value; and a deleted project's Environment goes once no Box made for
// it remains.

import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { CubicleApiError } from "@cubicle-hq/sdk";
import { installServices, run, writeVariables } from "../../src/server/on-box.ts";
import { forgetProject } from "../../src/server/project.ts";
import { parseServices } from "../../src/server/services.ts";
import { cubicle, liveLabels, liveRun, runner } from "./live.ts";

const greetingFile = "/home/cubicle/greeting";

const servicesFile = `services:\n  greet:\n    command: echo "$GREETING" > ${greetingFile}; exec sleep 600\n`;

const greeting = { name: "GREETING", value: "hello from pi-roam" };

const commandLimitSeconds = 30;

const polls = 12;

const pollMs = 5000;

// live.ts deletes this run's Boxes when the file ends.
test("given a service started before the variables, writing them restarts it with GREETING, a login shell has it, and no recorded argv does", async (t) => {
	const box = await cubicle.boxes.create({ size: "small", baseImage: "debian-cloud", labels: liveLabels });
	const onBox = async (command: string) => (await run(runner, box.id, ["sh", "-c", command], commandLimitSeconds)).log;

	await onBox("mkdir -p /home/cubicle/repo");
	await installServices(runner, box.id, parseServices(servicesFile).services);
	await onBox("sudo systemctl start cubicle-pi.target");
	await writeVariables(runner, box.id, [greeting]);
	let printed = await onBox(`cat ${greetingFile}`);

	for (let poll = 0; poll < polls && printed.trim() !== greeting.value; poll++) {
		printed = await sleep(pollMs).then(() => onBox(`cat ${greetingFile}`));
	}

	const inLoginShell = await onBox("bash -lc 'echo $GREETING'");
	const recordedArgvs: string[] = [];

	for await (const command of cubicle.boxes.commands(box.id).list()) {
		recordedArgvs.push(command.argv.join(" "));
	}

	const argvsWithTheValue = recordedArgvs.filter((argv) => argv.includes(greeting.value)).length;
	t.diagnostic(`service printed ${JSON.stringify(printed)}; login shell ${JSON.stringify(inLoginShell)}`);
	t.diagnostic(`${recordedArgvs.length} recorded commands, ${argvsWithTheValue} holding the value`);

	assert.deepEqual(
		{ printed: printed.trim(), inLoginShell: inLoginShell.trim(), argvsWithTheValue },
		{ printed: greeting.value, inLoginShell: greeting.value, argvsWithTheValue: 0 },
	);
});

test("given a deleted project's Environment on its Box, forgetting keeps it while the Box stays and deletes it once the Box goes", async (t) => {
	const environment = `pi-roam-live-${liveRun}-project`;
	await cubicle.environments.create(environment);

	const box = await cubicle.boxes.create({
		size: "small",
		baseImage: "debian-cloud",
		labels: liveLabels,
		environment,
	});

	// If the test stops early: the Box first, as an Environment can't go while a Box uses it.
	t.after(async () => {
		await cubicle.boxes.delete(box.id).catch(() => {});
		await cubicle.environments.delete(environment).catch(() => {});
	});
	const project = { snapshot: "", environment };
	const notFound = 404;

	const whileBoxLeft = await forgetProject({ client: cubicle, project, boxesLeft: 1 }).then(
		() => "passed",
		(error: Error) => error.message,
	);

	const kept = (await cubicle.environments.get(environment)).name;
	await cubicle.boxes.delete(box.id);
	await forgetProject({ client: cubicle, project, boxesLeft: 0 });

	const afterBoxGone = await cubicle.environments.get(environment).then(
		() => "still there",
		(error: CubicleApiError) => error.status,
	);

	t.diagnostic(`while the Box stayed: ${whileBoxLeft}; after it went: ${afterBoxGone}`);

	assert.deepEqual(
		{ whileBoxLeft, kept, afterBoxGone },
		{
			whileBoxLeft: `cubicle: Environment ${environment} waits for 1 Boxes to go`,
			kept: environment,
			afterBoxGone: notFound,
		},
	);
});

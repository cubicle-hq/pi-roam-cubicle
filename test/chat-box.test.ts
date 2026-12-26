// The project part's gate and prompt section (TDD D2, D3): which tool calls run, and what the agent is told.

import assert from "node:assert/strict";
import { test } from "node:test";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { CubicleBox } from "../src/contract.ts";
import { boxSection, refusal } from "../src/worker/chat-box.ts";

const chatBox = ids.thing("box-of-this-chat", CubicleBox);

const thisDevice = "this-device";

const readyOnChatBox = { step: "ready", machine: chatBox } as const;

test("given a conversation whose Box isn't made yet, a tool call is refused", () => {
	const location = { machine: thisDevice };

	assert.equal(refusal({ at: undefined, location }), "This chat's Box isn't ready yet. Nothing ran.");
});

test("given a ready chat a person moved to This device, a tool call is refused until the next request moves it back", () => {
	const location = { machine: thisDevice };

	assert.equal(
		refusal({ at: readyOnChatBox, location }),
		"This chat was moved off its Box, so nothing ran. Its next request moves it back.",
	);
});

test("given a ready chat on its Box, a tool call runs", () => {
	const location = { machine: chatBox };

	assert.equal(refusal({ at: readyOnChatBox, location }), undefined);
});

test("given a ready chat, the prompt section names its Box as the Cubicle tools' default", () => {
	assert.equal(
		boxSection(readyOnChatBox),
		"This chat runs on its own Cubicle Box box-of-this-chat, in /home/cubicle/repo. Cubicle tools act on it when you name no Box.",
	);
});

// The Box-per-chat project's part in each chat below it (TDD D1 to D3, D20). Before every model request it has the
// server ensure the chat's Box, then moves the conversation there. Until the conversation sits on its Box, every tool
// call is refused with the reason, and a prompt section tells the agent which Box it works on. A tool call that runs
// holds the Box awake, renewed every minute until it ends (TDD D7).

import type { Context } from "@earendil-works/pi-roam/v1";
import { contribute, type FacetHost, type PiRoamPrincipal, reportError, withTicks } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { chord, GenerationTask, hook, section, ToolTask } from "@earendil-works/pi-roam/v1/worker";
import { againWhen, SessionHarness, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { type CubicleBoxId, CubicleProject } from "../contract.ts";
import { CubicleChats, chatFolder } from "../own.ts";
import { boxesPlugin } from "../plugin.ts";
import { messageOf } from "../shared/fits.ts";

/** Where a conversation stands with its chat's Box: moved there, or the step that failed and why. */
export type ChatBoxStep = { step: "ready"; machine: CubicleBoxId } | { step: "making" | "moving"; reason: string };

/** Why a tool call must not run, given the conversation's step and where it works now; `undefined` lets it run. */
export function refusal({ at, location }: { at: ChatBoxStep | undefined; location: { machine: string } | undefined }) {
	if (at === undefined) {
		return "This chat's Box isn't ready yet. Nothing ran.";
	}

	if (at.step !== "ready") {
		return `This chat's Box isn't ready: ${at.step} failed (${at.reason}). Nothing ran. The person can press Try again.`;
	}

	if (location?.machine !== at.machine) {
		return "This chat was moved off its Box, so nothing ran. Its next request moves it back.";
	}

	return undefined;
}

/** How often a running tool call renews its hold on the chat's Box; the hold lapses 3 minutes after the last. */
const renewMs = 60_000;

/** What the agent is told about its Box before each request. */
export function boxSection(at: ChatBoxStep | undefined): string {
	if (at?.step !== "ready") {
		return (
			"This chat runs on its own Cubicle Box, which is made before your first tool call. " +
			`Your tools run there, in ${chatFolder}, whatever the machine line says for this request.`
		);
	}

	return `This chat runs on its own Cubicle Box ${at.machine}, in ${chatFolder}. Cubicle tools act on it when you name no Box.`;
}

/**
 * Gives `CubicleProject`'s part on `host`'s worker, only while the nearest project gives each chat its own Box.
 * Answers a conversation's Box once it sits there, for the Box tools' default.
 */
export function chatBoxPart(
	host: FacetHost<PiRoamPrincipal>,
): (conversation: ConversationKey) => CubicleBoxId | undefined {
	const steps = new Map<ConversationKey, ChatBoxStep>();
	/** Each running tool call's renewal timer, by call ID. */
	const renewals = new Map<string, ReturnType<typeof setInterval>>();

	contribute(host, boxesPlugin.id("chat-box"), (self) => {
		const harness = self.registry(SessionHarness);

		thingHarness(self, CubicleProject, (held, objects) => {
			const nearest = held.at(-1);
			const chat = nearest?.granted.has("chat") === true ? withTicks(nearest.ref, "chat") : undefined;

			if (nearest === undefined || chat === undefined) {
				return {};
			}

			const again = againWhen([chat.settings], (settings) => settings.perChat);

			if (!chat.settings.value.perChat) {
				return { again };
			}

			const workspace = objects.here.info.value.workspace;

			const tell = (what: "toolStarted" | "toolEnded", call: string, context: Context) =>
				chord(async (ctx) => {
					const chats = await ctx.get(CubicleChats, { workspace, project: nearest.thing });
					await chats[what]({ call }, ctx);
				}, context).catch((error) => reportError(`cubicle: ${what} on the chat's Box`, error, context));

			const beforeRequest = hook(GenerationTask, {
				// Never throws: Pi Roam skips a hook that throws and runs the request where the chat is (R1.8).
				beforeRequest: async (request, api, context) => {
					const conversation = conversationKey(api.conversationId);
					let failing: "making" | "moving" = "making";

					const at = await chord(async (ctx): Promise<ChatBoxStep> => {
						const chats = await ctx.get(CubicleChats, { workspace, project: nearest.thing });
						const by = request.messages.at(-1)?.role === "user" ? "person" : "agent";
						const { machine, folder } = await chats.ensure({ by }, ctx);
						failing = "moving";

						try {
							const now = await harness.value?.location(conversation, context);

							if (now?.machine !== machine || now.folder !== folder) {
								await objects.agent.moveLocation?.({ conversation, location: { machine, folder } }, ctx);
							}
						} catch (error) {
							// Tell the composer why the move failed; the tool gate tells the agent.
							await chats.moved({ failure: messageOf(error) }, ctx).catch((cause) => {
								reportError("cubicle: telling the composer the move failed", cause, context);
							});
							throw error;
						}

						await chats.moved({}, ctx);

						return { step: "ready", machine };
					}, context).catch((error): ChatBoxStep => {
						reportError("cubicle: the chat's Box", error, context);

						return { step: failing, reason: messageOf(error) };
					});

					steps.set(conversation, at);

					return undefined;
				},
			});

			// Every tool, not only machine tools, so no list of tools can go stale (TDD D2).
			const toolHooks = hook(ToolTask, {
				beforeTool: async (call, api, context) => {
					const conversation = conversationKey(api.conversationId);
					const location = await harness.value?.location(conversation, context);
					const block = refusal({ at: steps.get(conversation), location });

					if (block !== undefined) {
						return { block };
					}

					// Every wake runs the gate again, so a call already holding the Box keeps its one timer.
					if (!renewals.has(call.id)) {
						renewals.set(
							call.id,
							setInterval(() => void tell("toolStarted", call.id, context), renewMs),
						);
						await tell("toolStarted", call.id, context);
					}

					return undefined;
				},
				afterTool: async (call, _result, _api, context) => {
					const timer = renewals.get(call.id);

					if (timer === undefined) {
						return undefined;
					}

					clearInterval(timer);
					renewals.delete(call.id);
					await tell("toolEnded", call.id, context);

					return undefined;
				},
			});

			const prompt = section("cubicle_box", ({ conversationId }) =>
				boxSection(steps.get(conversationKey(conversationId))),
			);

			return { hooks: [beforeRequest, toolHooks], prompt: [prompt], again };
		});
	});

	return (conversation) => {
		const at = steps.get(conversation);

		return at?.step === "ready" ? at.machine : undefined;
	};
}

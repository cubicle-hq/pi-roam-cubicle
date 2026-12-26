// `CubicleChats` on the server (TDD D1): finds or makes the Box of a chat in a Box-per-chat project, from the project
// snapshot, and wakes it, so the chat can move there before its agent acts. Each step goes to the in-memory `chat-steps`
// document, which people's `CubicleChatBox` shows in the composer; its Try again ensures through `CubicleChats` (TDD D3).

import {
	type AdmitSelf,
	allow,
	type Ctx,
	constant,
	deny,
	type FacetHost,
	keyed,
	method,
	nul,
	obj,
	type PiRoamPrincipal,
	sessionOf,
	str,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
	callerKey,
	callerOfPrincipal,
	givesTo,
	makeThing,
	SessionAccess,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import { reconnectMachine } from "@earendil-works/pi-roam/v1/server/environments";
import { CubicleBox, CubicleBoxId, CubicleProject, type CubicleProjectId } from "../contract.ts";
import { messages } from "../messages.ts";
import { ChatStep, CubicleChatBox, CubicleChats, chatFolder } from "../own.ts";
import { boxesPlugin } from "../plugin.ts";
import { fits, messageOf } from "../shared/fits.ts";
import { CubicleAccess } from "./access.ts";
import { CubicleStore, madeRecord } from "./store.ts";

const noStep = (): ChatStep => ({ step: "none", project: "", reason: "" });

const Steps = boxesPlugin.document("chat-steps", { schema: ChatStep, version: 1, keyed: true, initial: noStep });

/** Each chat's step, keyed by its session, in memory. */
const ChatSteps = boxesPlugin.local("chat-step-memory", {
	version: 1,
	params: {},
	members: { steps: keyed(ChatStep), set: method(obj({ session: str(), at: ChatStep }), nul()) },
});

/** Serves `CubicleChats` and `CubicleChatBox` on `host`. */
export function serveChats(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(ChatSteps, (_params, self) => {
		const steps = self.document(Steps);

		return {
			steps,
			set: async ({ session, at }, ctx) => {
				await steps.change(session, (draft) => Object.assign(draft, at), ctx);

				return null;
			},
		};
	});
	host.serve(
		CubicleChatBox,
		({ workspace }, _principal, _admitted, self) => ({
			step: self.get(ChatSteps, {}).steps.at(sessionOf(workspace)),
		}),
		{ admit: admitPerson },
	);

	// One ensure at a time per chat, so requests of two conversations at once make one Box.
	const last = new Map<string, Promise<unknown>>();
	host.serve(
		CubicleChats,
		({ workspace, project }, principal, _admitted, self) => {
			const store = self.get(CubicleStore, {});
			const access = self.get(CubicleAccess, {});
			const things = self.get(Things, {});
			const session = sessionOf(workspace);
			const steps = self.get(ChatSteps, {});

			const setStep = (at: Partial<ChatStep>, ctx: Ctx) =>
				steps.set({ session, at: { ...noStep(), project, ...at } }, ctx);

			/** The chat's latest make attempt, its record, and the CubicleBox thing it names, "" before there is one. */
			async function latest(ctx: Ctx<PiRoamPrincipal>) {
				// Every attempt keeps its record, a failed one too, so the latest is the last before a gap.
				const recordOf = (attempt: number) => store.made.get(`chat-${session}-${attempt}`, ctx);
				let attempt = 0;

				while ((await recordOf(attempt + 1)) !== undefined) {
					attempt++;
				}

				const record = await recordOf(attempt);
				// A made record names the CubicleBox thing its make made, or "" before the thing exists.
				const machine = record?.thing ?? "";

				if (!fits(CubicleBoxId, machine)) {
					throw new Error(`cubicle: chat ${session}'s made record names no CubicleBox thing`);
				}

				return { attempt, record, machine };
			}

			async function ensure(ctx: Ctx<PiRoamPrincipal>) {
				const { attempt, record, machine } = await latest(ctx);

				if (machine !== "" && (await store.boxes.get(machine, ctx))?.boxId) {
					// The move connects first, so a paused Box wakes before it (R2.6); the chat's request is the wake intent.
					if (!(await access.isRunning({ machine }, ctx))) {
						await access.startBox({ machine }, ctx);
						await reconnectMachine(machine, ctx);
					}

					return { machine, folder: chatFolder };
				}

				// A reserved make carries on under its key, since make finds a lost answer by its label. Any other record
				// names a failed or gone Box, and Cubicle keeps a used key 7 days, so the chat moves to its next attempt.
				const key = `chat-${session}-${record?.boxId === "" && machine !== "" ? attempt : attempt + 1}`;
				const input = { mode: "snapshot", project, key } as const;
				const by = { kind: "agent", session } as const;
				await setStep({ step: "making" }, ctx);

				try {
					const made = await makeThing(things, CubicleBox, { workspace, name: "Chat Box", input, by }, ctx);

					return { machine: made.thing, folder: chatFolder };
				} catch (error) {
					await store.setMade({ key, made: madeRecord({ boxId: "", org: "", project, thing: "" }) }, ctx);
					throw error;
				}
			}

			/** Holds the chat's Box awake for tool call `call` while `held`; the worker renews it every minute. */
			async function hold({ call, held }: { call: string; held: boolean }, ctx: Ctx<PiRoamPrincipal>) {
				const { machine } = await latest(ctx);

				if (machine !== "") {
					await access.hold({ machine, lease: `${session}/${call}`, held }, ctx);
				}

				return null;
			}

			return {
				ensure: ({ by }, ctx) => {
					const run = async () => {
						try {
							const at = await ensure(ctx);
							// Each request is the agent's work; the person's message, or their Try again, is theirs too.
							const person = by === "person" || principal.kind === "person";
							await access.used({ machine: at.machine, person }, ctx);
							await setStep({ step: "moving" }, ctx);

							return at;
						} catch (error) {
							await setStep({ step: "failed", reason: messageOf(error) }, ctx);
							throw error;
						}
					};

					const next = (last.get(session) ?? Promise.resolve()).then(run, run);
					const forget = () => last.get(session) === next && last.delete(session);
					last.set(session, next);
					next.then(forget, forget);

					return next;
				},
				moved: ({ failure }, ctx) =>
					setStep(failure === undefined ? { step: "ready" } : { step: "failed", reason: failure }, ctx),
				toolStarted: ({ call }, ctx) => hold({ call, held: true }, ctx),
				toolEnded: ({ call }, ctx) => hold({ call, held: false }, ctx),
			};
		},
		{ admit: admitChat },
	);
}

const NOT_IN_CHAT = deny("cubicle: not an agent of this chat holding its project", messages.message("notAgent"));

const IN_CHAT = allow({});

/** Lets in the chat's own agents while they hold `project` with its chat tick, and people who may move the chat. */
function admitChat(
	{ workspace, project }: { workspace: WorkspaceId; project: CubicleProjectId },
	principal: PiRoamPrincipal,
	self: AdmitSelf,
) {
	// Try again ensures the Box, then the person's page moves the chat as the agent's part would.
	if (principal.kind === "person") {
		return admitPerson({ workspace }, principal, self, "configure");
	}

	const caller = callerOfPrincipal(principal);

	if (caller.kind !== "agent" || caller.session !== sessionOf(workspace)) {
		return constant(NOT_IN_CHAT);
	}

	return self.derive([givesTo(self, workspace, caller)], ([answers]) => {
		const answer = Object.hasOwn(answers, project) ? answers[project] : undefined;

		return answer?.kind === CubicleProject.name && answer.ticks.includes("chat") ? IN_CHAT : NOT_IN_CHAT;
	});
}

const NOT_IN_SESSION = deny("cubicle: no access to this chat");

/** Lets in people holding `tick` on the chat's agent; every person let in on it holds read. */
function admitPerson(
	{ workspace }: { workspace: WorkspaceId },
	principal: PiRoamPrincipal,
	self: AdmitSelf,
	tick = "read",
) {
	if (principal.kind !== "person") {
		return constant(NOT_IN_SESSION);
	}

	const access = self.get(SessionAccess, { session: sessionOf(workspace), callerKey: callerKey(principal) });

	return self.derive([access.answer], ([answer]) => (answer?.ticks.includes(tick) ? IN_CHAT : NOT_IN_SESSION));
}

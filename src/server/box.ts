// `CubicleBox` kind on the server (`thingServer`): implements `pi.environments.machine`.

import { randomUUID } from "node:crypto";
import { type Ctx, type FacetHost, invalid, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { makeThing, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	MachineConnections,
	machineGone,
	machineStatus,
	reconnectMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import { CubicleBox } from "../contract.ts";
import { CubicleAccess } from "./access.ts";
import { cubicleApi, resize, snapshotOf, snapshotQuota } from "./api.ts";
import { unmade } from "./boxes.ts";
import { listeningPorts } from "./listening-ports.ts";
import { deleteAfter } from "./loop.ts";
import { tryIt } from "./on-box.ts";
import { restartService, serviceHealth, serviceLogs } from "./services.ts";
import { CubicleStore } from "./store.ts";

/** Serves the `CubicleBox` kind on `host`. */
export function serveBox(host: FacetHost<PiRoamPrincipal>): void {
	thingServer(host, CubicleBox, {
		policy: { restrict: {} },
		implement: ({ thing, workspace, caller, self }) => {
			const store = self.get(CubicleStore, {});
			const access = self.get(CubicleAccess, {});
			const connections = self.registry(MachineConnections);
			const things = self.get(Things, {});
			const api = cubicleApi(self);
			const value = store.boxes.at(thing);
			const problem = access.boxProblems.at(thing);

			/** The make key and record of this thing's Box, when the plugin made it. */
			const made = async (ctx: Ctx) => {
				const boxId = (await store.boxes.get(thing, ctx))?.boxId;

				if (!boxId) {
					return undefined;
				}

				for (const key of await store.madeOf({ thing }, ctx)) {
					const record = await store.made.get(key, ctx);

					if (record?.boxId === boxId) {
						return { key, record };
					}
				}

				return undefined;
			};

			/** This thing's Cubicle Box ID; throws while it has none. */
			const boxIdOf = async (ctx: Ctx) => {
				const boxId = (await store.boxes.get(thing, ctx))?.boxId;

				if (!boxId) {
					throw invalid("args", `cubicle: box ${thing} has no Cubicle Box`);
				}

				return boxId;
			};

			/** This thing's Cubicle Box ID, once a person's or an agent's call woke the Box through the gate (TDD D8). */
			const woken = async (ctx: Ctx) => {
				await access.startBox({ machine: thing }, ctx);

				return boxIdOf(ctx);
			};

			return {
				status: machineStatus(self, thing),
				desktopInfo: (_, ctx) => access.desktopInfo({ machine: thing }, ctx),
				beginDesktop: (_, ctx) => access.beginDesktop({ machine: thing }, ctx),
				listeningPorts: async (_args, ctx) => {
					// Reaching a machine over SSH can wake it. Check live state first.
					if (!(await access.isRunning({ machine: thing }, ctx))) return null;
					const host = await connections.value.reach(thing, CubicleBox.name, ctx);
					if (!host) throw new Error("Box connection unavailable");
					return listeningPorts(host.env, ctx);
				},
				boxId: () => self.derive([value], ([stored]) => stored.boxId),
				boxName: () => self.derive([value], ([stored]) => stored.boxName),
				org: () => self.derive([value], ([stored]) => stored.org),
				environment: () => self.derive([value], ([stored]) => stored.environment),
				setEnvironment: (args, ctx) => access.setEnvironment({ machine: thing, args }, ctx),
				boxState: () => self.derive([value], ([stored]) => stored.boxState),
				size: () => self.derive([value], ([stored]) => stored.size),
				sshHost: () => self.derive([value], ([stored]) => stored.sshHost),
				problem: () => self.derive([problem], ([last]) => last.problem),
				refresh: async (_args, ctx) => {
					await access.refreshBox({ machine: thing }, ctx);
					return null;
				},
				start: async (_args, ctx) => {
					await access.startBox({ machine: thing }, ctx);
					await reconnectMachine(thing, ctx);
					return null;
				},
				pause: async ({ includeMemory }, ctx) => {
					await access.pauseBox(
						{ machine: thing, ...(includeMemory === undefined ? {} : { includeMemory }) },
						ctx,
					);
					await reconnectMachine(thing, ctx);
					return null;
				},
				snapshot: ({ name, includeMemory }, ctx) =>
					access.snapshotBox(
						{ machine: thing, name, ...(includeMemory === undefined ? {} : { includeMemory }) },
						ctx,
					),
				resize: async ({ size }, ctx) => {
					const boxId = (await store.boxes.get(thing, ctx))?.boxId ?? "";
					await api.withCubicle(ctx, (client, _account, apiKey) =>
						resize(client, { apiUrl: api.controllerUrl, apiKey }, { boxId, size, signal: ctx.abortSignal }),
					);
					await access.refreshBox({ machine: thing }, ctx);
					await reconnectMachine(thing, ctx);

					return null;
				},
				restart: async (_args, ctx) => {
					await access.restartBox({ machine: thing }, ctx);
					await reconnectMachine(thing, ctx);

					return null;
				},
				tryIt: async ({ command }, ctx) => {
					const boxId = await woken(ctx);
					await access.used({ machine: thing, person: true }, ctx);

					return api.withRunner(ctx, (runner) => tryIt(runner, boxId, command));
				},
				deleteRemote: async (_args, ctx) => {
					const found = await made(ctx);
					await access.deleteRemoteBox({ machine: thing }, ctx);

					if (found) {
						await store.setMade({ key: found.key, made: unmade(found.record) }, ctx);
					}

					// The machine goes with the Box, so none stays marked "Deleted" (R1.24). With the record emptied, the
					// thing's deleted hook finds no Box to pause.
					await machineGone(thing, ctx);
					await things.remove({ thing }, ctx);

					return null;
				},
				deletion: async (_args, ctx) => {
					const record = (await made(ctx))?.record;

					return record ? { keep: record.keep, deleteAfter: deleteAfter(record) } : null;
				},
				keep: async ({ keep }, ctx) => {
					const found = await made(ctx);

					if (!found) {
						throw invalid("args", "cubicle: only a Box the plugin made can be kept");
					}

					await store.setMade({ key: found.key, made: { ...found.record, keep } }, ctx);

					return null;
				},
				awakeHolders: async (_args, ctx) => access.awakeHolders({ machine: thing }, ctx),
				services: async (_args, ctx) => {
					if (!(await access.isRunning({ machine: thing }, ctx))) {
						return null;
					}

					const boxId = await boxIdOf(ctx);

					return api.withRunner(ctx, (runner) => serviceHealth(runner, boxId));
				},
				restartService: async ({ name }, ctx) => {
					const boxId = await woken(ctx);
					await api.withRunner(ctx, (runner) => restartService(runner, boxId, name));

					return null;
				},
				serviceLogs: async ({ name }, ctx) => {
					const boxId = await woken(ctx);

					return api.withRunner(ctx, (runner) => serviceLogs(runner, boxId, name));
				},
				snapshots: (_args, ctx) => api.withCubicle(ctx, (client, account) => snapshotQuota(client, account.org)),
				restore: async ({ snapshot }, ctx) => {
					await access.restoreBox({ machine: thing, snapshot }, ctx);
					await reconnectMachine(thing, ctx);

					return null;
				},
				newBoxFrom: async ({ snapshot }, ctx) => {
					const boxId = await boxIdOf(ctx);
					const { name } = await api.withCubicle(ctx, (client) => snapshotOf(client, boxId, snapshot));
					// A new key each time, so each press makes its own Box.
					const input = { mode: "copy", snapshot, key: `copy-${randomUUID()}` } as const;
					const by = caller.kind === "server" ? ({ kind: "thing", thing } as const) : caller;
					await makeThing(things, CubicleBox, { workspace, name, input, by }, ctx);

					return null;
				},
				reset: async (_args, ctx) => {
					// resetBox refuses a Box with no made record, as it finds none under "".
					await access.resetBox({ machine: thing, key: (await made(ctx))?.key ?? "" }, ctx);
					await reconnectMachine(thing, ctx);

					return null;
				},
				deleteSnapshot: async ({ snapshot }, ctx) => {
					const boxId = await boxIdOf(ctx);
					await api.withCubicle(ctx, async (client) => {
						await snapshotOf(client, boxId, snapshot);
						await client.snapshots.delete(snapshot, { signal: ctx.abortSignal });
					});

					return null;
				},
			};
		},
		making: async ({ thing, input, by }, ctx) => {
			const access = await ctx.get(CubicleAccess, {});
			const agent = by.kind === "agent" ? by.session : "";
			await access.makeBox({ machine: thing, input, agent }, ctx);
		},
		deleted: async (thing, ctx) => {
			await machineGone(thing, ctx);
			await (await ctx.get(CubicleAccess, {})).forgetBox({ machine: thing }, ctx);
		},
	});
}

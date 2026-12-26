// Serves `CubicleBoxHooks` for other plugins' server code (TDD D14). Their wake goes through the wake gate as an agent's
// would, and opens the agent's 5-minute window, so the loop doesn't pause the Box again at its next tick (R2.4). Their
// readiness check runs through the BoxRunner, so it works on either transport (TDD D4). Their leases sit beside the
// chats' tool call leases in CubicleAccess's clocks, named by the caller so the Box page shows who holds a Box awake.
// A caller's pool Boxes and forks live in Pi, and their made records name it as owner. Only a Box whose record does may
// be forked, run on or deleted (R2.23); the caller names itself, so this guards against mistakes, not malice. Each
// caller's data for a Box goes when the Box's thing does.

import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { type Ctx, type FacetHost, invalid, type PiRoamPrincipal, type ThingId } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { machineGone } from "@earendil-works/pi-roam/v1/server/environments";
import {
	BoxCleanupPaths,
	BoxEgressHosts,
	BoxEvents,
	BoxReadiness,
	type BoxReadinessCheck,
	BoxSecrets,
	BoxServices,
	BoxSetupSteps,
	type BoxView,
	CubicleBoxHooks,
} from "../contract.server.ts";
import { CubicleBox, CubicleBoxId, type CubicleBoxInput } from "../contract.ts";
import { fits } from "../shared/fits.ts";
import { CubicleAccess } from "./access.ts";
import { cubicleApi } from "./api.ts";
import { boxView, unmade } from "./boxes.ts";
import { CubicleStore } from "./store.ts";

/** How long a wake waits for its readiness check to pass. */
const readyMs = 60_000;

/** How long a wake waits between tries of its readiness check. */
const retryMs = 500;

/** Each readiness command's limit on the Box, and a `run`'s unless the caller sets one. */
const commandSeconds = 30;

/** Serves `CubicleBoxHooks` and the registries other plugins contribute to on `host`. */
export function serveHooks(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(BoxServices, { compose: (table) => table.map(({ plugin, value }) => ({ plugin, services: value })) });
	host.serve(BoxSetupSteps, { compose: (table) => table.map(({ plugin, value }) => ({ plugin, steps: value })) });
	host.serve(BoxCleanupPaths, { compose: (table) => table.map(({ plugin, value }) => ({ plugin, paths: value })) });
	host.serve(BoxEgressHosts, { compose: (table) => table.map(({ plugin, value }) => ({ plugin, hosts: value })) });
	host.serve(BoxEvents, { compose: (table) => table.flatMap(({ value }) => value) });
	// Reversed, so the first secret for a service is the one the map keeps.
	host.serve(BoxSecrets, {
		compose: (table) =>
			new Map(table.flatMap(({ value }) => value.map((each) => [each.service, each] as const)).reverse()),
	});
	host.serve(BoxReadiness, {
		compose(table) {
			const checks = new Map<string, BoxReadinessCheck>();

			for (const { value } of table) {
				for (const each of value) {
					if (!checks.has(each.name)) {
						checks.set(each.name, each);
					}
				}
			}

			return checks;
		},
	});
	host.serve(CubicleBoxHooks, ({ caller }, self) => {
		const access = self.get(CubicleAccess, {});
		const store = self.get(CubicleStore, {});
		const things = self.get(Things, {});
		const readiness = self.registry(BoxReadiness);
		const api = cubicleApi(self);

		const viewOf = async (box: CubicleBoxId, ctx: Ctx): Promise<BoxView> => {
			const stored = await store.boxes.get(box, ctx);

			if (!stored?.boxId) {
				throw invalid("args", `cubicle: box ${box} has no Cubicle Box`);
			}

			return boxView(box, stored);
		};

		/** The make key and record of `box`'s Box, when the caller made it; refuses any other Box (R2.23). */
		const owned = async (box: CubicleBoxId, ctx: Ctx) => {
			const { boxId } = await viewOf(box, ctx);

			for (const key of await store.madeOf({ thing: box }, ctx)) {
				const record = await store.made.get(key, ctx);

				if (caller !== "" && record?.boxId === boxId && record.owner === caller) {
					return { key, record };
				}
			}

			throw invalid("args", `cubicle: ${caller} didn't make box ${box}, so it may only wake, lease and read it`);
		};

		/** Wakes the Box through the gate, as an agent's use would. */
		const woken = async (box: CubicleBoxId, ctx: Ctx) => {
			await access.startBox({ machine: box }, ctx);
			await access.used({ machine: box, person: false }, ctx);
		};

		/** Makes a Box in Pi from `input`, made by thing `from` and owned by the caller, or answers the one an earlier call
		 * made under the same key. */
		const madeForCaller = async (
			input: Extract<CubicleBoxInput, { key: string }>,
			made: { name: string; from: ThingId },
			ctx: Ctx,
		) => {
			const earlier = (await store.made.get(input.key, ctx))?.thing ?? "";
			const { name, from } = made;
			const by = { kind: "thing", thing: from } as const;
			const workspace = await things.pi({}, ctx);

			const box =
				fits(CubicleBoxId, earlier) && earlier !== ""
					? earlier
					: (await makeThing(things, CubicleBox, { workspace, name, input, by }, ctx)).thing;

			const record = await store.made.get(input.key, ctx);

			if (record && record.owner !== caller) {
				await store.setMade({ key: input.key, made: { ...record, owner: caller } }, ctx);
			}

			return viewOf(box, ctx);
		};

		return {
			keepAwake: async ({ box, seconds }, ctx) => {
				const lease = randomUUID();
				await access.hold({ machine: box, lease, held: true, seconds, holder: caller }, ctx);

				return { lease };
			},
			renewLease: async ({ lease }, ctx) => {
				if (!(await access.renewLease({ lease }, ctx))) {
					throw invalid("args", `cubicle: lease ${lease} has ended; take a new one with keepAwake`);
				}

				return null;
			},
			releaseLease: async ({ lease }, ctx) => access.releaseLease({ lease }, ctx),
			boxView: async ({ box }, ctx) => {
				await access.refreshBox({ machine: box }, ctx);

				return viewOf(box, ctx);
			},
			wake: async ({ box, ready }, ctx) => {
				const check = ready === undefined ? undefined : readiness.value.get(ready);

				if (ready !== undefined && !check) {
					throw invalid("args", `cubicle: no plugin registered the readiness check ${ready}`);
				}

				await woken(box, ctx);

				const view = await viewOf(box, ctx);

				if (!check) {
					return view;
				}

				await api.withRunner(ctx, async (runner) => {
					const run = (argv: string[]) => runner.run(view.boxId, { argv, timeoutSeconds: commandSeconds });
					const deadline = Date.now() + readyMs;

					while (!(await check.check(view, run))) {
						if (Date.now() > deadline) {
							throw invalid("args", `cubicle: box ${box} wasn't ready by ${ready} within ${readyMs / 1000} s`);
						}

						await sleep(retryMs, undefined, { signal: ctx.abortSignal });
					}
				});

				return view;
			},
			makePoolBox: async ({ project, key }, ctx) => {
				const input = { mode: "snapshot", project, key: `pool-${caller}-${key}` } as const;

				return madeForCaller(input, { name: `Pool Box of ${caller}`, from: project }, ctx);
			},
			forkBox: async ({ box, key }, ctx) => {
				const { record } = await owned(box, ctx);
				const { name } = await viewOf(box, ctx);
				const input = { mode: "fork", box: record.boxId, key: `fork-${caller}-${key}` } as const;

				return madeForCaller(input, { name: `Fork of ${name}`, from: box }, ctx);
			},
			run: async ({ box, argv, timeoutSeconds = commandSeconds }, ctx) => {
				const { record } = await owned(box, ctx);
				await woken(box, ctx);

				return api.withRunner(ctx, (runner) => runner.run(record.boxId, { argv, timeoutSeconds }));
			},
			deleteBox: async ({ box }, ctx) => {
				const { key, record } = await owned(box, ctx);
				// As the Box page's Delete: the machine and thing go with the Box, and the thing's deleted hook finds no record.
				await access.deleteRemoteBox({ machine: box }, ctx);
				await store.setMade({ key, made: unmade(record) }, ctx);
				await machineGone(box, ctx);
				await things.remove({ thing: box }, ctx);

				return null;
			},
			boxData: async ({ box }, ctx) => (await store.boxData.get(`${box}/${caller}`, ctx))?.value ?? "",
			setBoxData: async ({ box, value }, ctx) => {
				await viewOf(box, ctx);
				await store.setBoxData({ key: `${box}/${caller}`, value }, ctx);

				return null;
			},
		};
	});
}

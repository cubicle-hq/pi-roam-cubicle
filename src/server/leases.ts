// Each made Box's agent and person clocks (TDD D7), in server memory: a Box may pause 5 minutes after the agent's last
// work and 20 after the person's last message (PRD D5), and never while a lease holds it.

export type IdleWindows = { agentMs: number; personMs: number };

/** Amp's windows, or shorter ones from `CUBICLE_AGENT_IDLE_SECONDS` and `CUBICLE_PERSON_IDLE_SECONDS`. */
export function idleWindows(env = process.env): IdleWindows {
	const { CUBICLE_AGENT_IDLE_SECONDS: agent, CUBICLE_PERSON_IDLE_SECONDS: person } = env;

	return { agentMs: Number(agent ?? 5 * 60) * 1000, personMs: Number(person ?? 20 * 60) * 1000 };
}

/** How long a tool call's lease outlives the worker's last renewal, sent every minute (TDD D7). */
export const toolLeaseMs = 3 * 60_000;

/** Clocks keyed by Cubicle Box ID; `now` reads the time. */
export function idleClocks(windows: IdleWindows, now = Date.now) {
	const agent = new Map<string, number>();
	const person = new Map<string, number>();
	const states = new Map<string, string>();
	/** Each lease's Box, end time, length and holder (a plugin's name, "" for a chat's tool call), by lease ID. */
	const leases = new Map<string, { boxId: string; until: number; ms: number; holder: string }>();

	return {
		agentWorked: (boxId: string) => void agent.set(boxId, now()),
		personSpoke: (boxId: string) => void person.set(boxId, now()),
		/** Holds Box `boxId` awake for `ms` under `lease`; taking or renewing it is the agent's work. */
		hold(boxId: string, lease: string, ms: number, holder = "") {
			leases.set(lease, { boxId, until: now() + ms, ms, holder });
			agent.set(boxId, now());
		},
		/** Holds `lease` for its length again from now; false once it ended or lapsed. */
		renew(lease: string) {
			const held = leases.get(lease);

			if (!held || held.until <= now()) {
				return false;
			}

			leases.set(lease, { ...held, until: now() + held.ms });
			agent.set(held.boxId, now());

			return true;
		},
		/** Who holds Box `boxId` awake, each holder once with its latest end time. */
		holders(boxId: string) {
			const untils = new Map<string, number>();

			for (const { boxId: heldBox, until, holder } of leases.values()) {
				if (heldBox === boxId && until > now()) {
					untils.set(holder, Math.max(until, untils.get(holder) ?? 0));
				}
			}

			return [...untils].map(([holder, until]) => ({ holder, until: new Date(until).toISOString() }));
		},
		/** Ends `lease`, if held; its end is the agent's work. */
		drop(lease: string) {
			const held = leases.get(lease);
			leases.delete(lease);

			if (held) {
				agent.set(held.boxId, now());
			}
		},
		/**
		 * Whether Box `boxId`, now in `state`, is past both windows. Its first sight counts as the agent's work, so nothing
		 * pauses right after the server starts or a Box is made (R2.3). Seen running after paused, a wake from outside the
		 * plugin (a preview visit, the person's own SSH) counts as the person's.
		 */
		idle(boxId: string, state: string) {
			const was = states.get(boxId);
			states.set(boxId, state);

			if ((was === "paused" || was === "pausing") && state === "running") {
				person.set(boxId, now());
			}

			const last = agent.get(boxId) ?? now();
			agent.set(boxId, last);

			for (const [lease, { until }] of leases) {
				if (until <= now()) {
					leases.delete(lease);
				}
			}

			if ([...leases.values()].some((held) => held.boxId === boxId)) {
				return false;
			}

			return now() - last >= windows.agentMs && now() - (person.get(boxId) ?? -Infinity) >= windows.personMs;
		},
	};
}

export type IdleClocks = ReturnType<typeof idleClocks>;

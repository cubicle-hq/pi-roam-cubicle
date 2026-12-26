// The server's SSH relay (TDD D15): a pi-env connection reaches a Box through a Unix socket in a folder only the Pi's
// user may open, naming a ticket, so whoever connects is never handed the key. Each holder of a Box shares one ticket,
// revoked 2 minutes after its last reference closes, since references open and close on every call (R2.25).

import type { ChildProcessByStdio } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import type { CubicleTarget } from "../own.ts";
import { messageOf } from "../shared/fits.ts";
import { firstLine } from "../shared/relayed.ts";
import type { CubicleClient } from "./client.ts";
import type { WakeGate } from "./gate.ts";

/** A pi-env daemon serving one channel's token on its stdin and stdout. */
export type Daemon = ChildProcessByStdio<Writable, Readable, null>;

/** Starts a daemon on the Box of `target` serving `token`, or throws to refuse the channel. */
export type RelayOpen = (target: CubicleTarget, token: string) => Promise<Daemon>;

/** Whether a ticket's holder may still reach its Box; false revokes the ticket. */
export type RelayAllowed = () => Promise<boolean>;

type Held = {
	key: string;
	target: CubicleTarget;
	refs: number;
	channels: Set<Socket>;
	allowed?: RelayAllowed;
	revoke?: NodeJS.Timeout;
};

/** How long a ticket outlives its last reference. */
const graceMs = 2 * 60_000;

/** How often each holder's access is checked again, so a lost one ends its ticket within the 2-minute bound (PRD D20). */
const accessCheckMs = 30_000;

/**
 * Listens in a new 0700 folder; `take` hands out tickets, and each channel that names one gets a daemon from `open`. A
 * ticket whose holder loses access is revoked at its next channel or the next check, whichever comes first.
 */
export async function boxRelay(open: RelayOpen, grace = graceMs, checkMs = accessCheckMs) {
	// mkdtemp makes the folder 0700, so only the Pi's own user can reach the socket.
	const folder = await mkdtemp(join(tmpdir(), "cubicle-relay-"));
	const socket = join(folder, "relay.sock");
	const tickets = new Map<string, Held>();

	const revoke = (ticket: string, held: Held) => {
		tickets.delete(ticket);

		for (const channel of held.channels) {
			channel.destroy();
		}
	};

	const stillAllowed = async (ticket: string, held: Held) => {
		if (await (held.allowed?.() ?? true)) {
			return true;
		}

		revoke(ticket, held);

		return false;
	};

	const accessChecks = setInterval(() => {
		for (const [ticket, held] of tickets) {
			// A failed check keeps the ticket; the next one asks again.
			stillAllowed(ticket, held).catch(() => true);
		}
	}, checkMs).unref();

	// A channel's first line is `<ticket> <token>`; the answer is `ok`, then the daemon's bytes, or `no <why>`.
	const accept = async (channel: Socket) => {
		channel.on("error", () => channel.destroy());
		const [ticket = "", token = ""] = (await firstLine(channel)).line.split(" ");
		const held = tickets.get(ticket);
		const admitted = held && (await stillAllowed(ticket, held)) && /^[0-9a-f]+$/.test(token);
		const daemon = held && admitted ? await open(held.target, token) : undefined;

		if (!held || !daemon || tickets.get(ticket) !== held) {
			daemon?.kill();
			throw new Error("cubicle: this relay ticket was revoked");
		}

		const end = () => {
			held.channels.delete(channel);
			daemon.kill();
			channel.destroy();
		};

		held.channels.add(channel);
		channel.write("ok\n");
		channel.pipe(daemon.stdin);
		daemon.stdout.pipe(channel);
		channel.on("close", end);
		daemon.on("close", end);
	};

	const server = createServer((channel) => {
		accept(channel).catch((error) => channel.end(`no ${messageOf(error).split("\n")[0]}\n`));
	});

	server.listen(socket);
	await once(server, "listening");

	return {
		socket,
		/**
		 * The ticket `holder` shares for `machine`'s Box, now at `target`, with one more reference to drop; `allowed`, when
		 * given, replaces the holder's access check.
		 */
		take(holder: string, machine: string, target: CubicleTarget, allowed?: RelayAllowed) {
			const key = `${holder} ${machine}`;
			const fresh: Held = { key, target, refs: 0, channels: new Set() };
			const found = [...tickets].find(([, each]) => each.key === key);
			const [ticket, held] = found ?? [randomBytes(24).toString("hex"), fresh];

			clearTimeout(held.revoke);
			held.refs++;
			held.target = target;
			held.allowed = allowed ?? held.allowed;
			tickets.set(ticket, held);

			return ticket;
		},
		/** Drops a reference to `ticket`; the last one revokes it after the grace, closing its channels. */
		drop(ticket: string) {
			const held = tickets.get(ticket);

			if (held && --held.refs === 0) {
				held.revoke = setTimeout(() => revoke(ticket, held), grace).unref();
			}
		},
		async close() {
			clearInterval(accessChecks);

			for (const [ticket, held] of tickets) {
				revoke(ticket, held);
			}

			server.close();
			await rm(folder, { recursive: true, force: true });
		},
	};
}

/**
 * Opens a channel only once the gate admits its Box, holding the Box's lock until pi-env answers, so a Pause can't land
 * between admit and the connect (R3.1's open race), then re-checks Cubicle's own idle pause as the SSH runner does.
 */
export function gatedOpen(gate: WakeGate, withClient: WithClient, connect: RelayOpen): RelayOpen {
	return (target, token) =>
		withClient((client) =>
			gate.withBox(target.user, async () => {
				const box = await gate.admit(client, target.user);
				const connectedAt = Date.now();
				const daemon = await connect(target, token);
				await once(daemon.stdout, "readable");

				try {
					await gate.recheck(client, box, connectedAt);
				} catch (error) {
					daemon.kill();
					throw error;
				}

				return daemon;
			}),
		);
}

type WithClient = (use: (client: CubicleClient) => Promise<Daemon>) => Promise<Daemon>;

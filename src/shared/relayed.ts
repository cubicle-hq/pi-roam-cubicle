// A pi-env transport through the server's SSH relay (TDD D15): it names a ticket, never a key. Types-only API imports,
// so the server's keeper and, from slice 40, workers can share it.

import { connect } from "node:net";
import type { Readable } from "node:stream";
import type { Transport, TransportEvents } from "@earendil-works/pi-roam/v1/worker";

const NEWLINE = 10;

/** The first line `channel` reads and the bytes after it, leaving the channel paused; throws if it closes first. */
export async function firstLine(channel: Readable) {
	let head = Buffer.alloc(0);

	for await (const chunk of channel.iterator({ destroyOnReturn: false })) {
		head = Buffer.concat([head, Buffer.from(chunk)]);
		const end = head.indexOf(NEWLINE);

		if (end !== -1) {
			return { line: head.subarray(0, end).toString(), rest: head.subarray(end + 1) };
		}
	}

	throw new Error("cubicle: the relay channel closed");
}

/** Opens a relay channel on `socket` for `ticket`; the relay answers `ok` and then pi-env's bytes, or `no <why>`. */
export function relayed(socket: string, ticket: string) {
	return async (token: string, events: TransportEvents, signal: AbortSignal): Promise<Transport> => {
		const channel = connect(socket);
		signal.addEventListener("abort", () => channel.destroy(), { once: true });
		channel.write(`${ticket} ${token}\n`);
		const { line, rest } = await firstLine(channel);

		if (line !== "ok") {
			channel.destroy();
			throw new Error(line.replace(/^no /, ""));
		}

		channel.on("data", (chunk: Buffer) => events.data(chunk));
		channel.on("error", (error) => events.end(error.message));
		channel.on("close", () => events.end("cubicle: the relay channel closed"));
		events.data(rest);

		return { write: (data) => channel.write(data), close: () => void channel.end() };
	};
}

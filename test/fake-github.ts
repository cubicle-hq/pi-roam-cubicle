// A fake GitHub REST API for server tests: it answers every installation token request with `token`, and keeps each.

import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { text } from "node:stream/consumers";
import { int, obj } from "@earendil-works/pi-roam/v1";
import { fits } from "../src/shared/fits.ts";

/** A server's address once it listens on a TCP port. */
const Listening = obj({ port: int() }, { open: true });

/** A token request as the fake saw it. */
type TokenRequest = { path: string; authorization: string; body: { repositories: string[]; permissions: object } };

/** Starts the fake on a free local port; every token request gets `token`. */
export async function fakeGithub({ token }: { token: string }) {
	const requests: TokenRequest[] = [];

	const answer = async (req: IncomingMessage, res: ServerResponse) => {
		const body = JSON.parse(await text(req));
		requests.push({ path: `${req.method} ${req.url}`, authorization: req.headers.authorization ?? "", body });
		res.writeHead(201, { "content-type": "application/json" });
		res.end(JSON.stringify({ token }));
	};

	const server = createServer((req, res) => void answer(req, res));

	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", resolve);
	});
	const address = server.address();
	assert.ok(fits(Listening, address), "the server listens on a TCP port");
	const { port } = address;

	return {
		url: `http://127.0.0.1:${port}`,
		requests,
		close: () =>
			new Promise<void>((resolve) => {
				server.close(() => resolve());
			}),
	};
}

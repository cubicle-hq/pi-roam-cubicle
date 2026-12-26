import assert from "node:assert/strict";
import { it } from "node:test";
import { desktopSocket } from "../src/server/desktop.ts";

const endpoint = "https://controller.example.com";
const box = { managed: true, id: "box", name: "demo", image: "debian-desktop", state: "running" };
const signal = new AbortController().signal;
it("rejects manual credentials, headless templates and paused Boxes before requesting VNC", async () => {
	for (const info of [
		{ ...box, managed: false },
		{ ...box, state: "paused" },
		...["debian-cloud", "ubuntu-ci", "unknown", ""].map((image) => ({ ...box, image })),
	]) {
		await assert.rejects(
			desktopSocket(endpoint, "key", info, signal, async () => assert.fail("Unexpected request")),
			/running desktop/,
		);
	}
});
it("uses the existing installation directly and exposes only the one-use relay ticket", async () => {
	const id = "12345678-1234-1234-1234-123456789012";
	for (const image of ["debian-desktop", "omarchy-desktop"]) {
		const socket = await desktopSocket(endpoint, "cbk_pi", { ...box, image }, signal, async (url, options) => {
			assert.equal(url, `${endpoint}/private/boxes/box/desktop`);
			assert.equal(options?.redirect, "error");
			assert.equal(new Headers(options?.headers).get("authorization"), "Bearer cbk_pi");
			return Response.json({ id, ticket: "single-use" });
		});
		assert.equal(socket, `wss://controller.example.com/private/desktop/${id}/ws?ticket=single-use`);
	}
	assert.equal(
		await desktopSocket(endpoint, "cbk_pi", box, signal, async () => new Response(null, { status: 401 })),
		null,
	);
	await assert.rejects(
		desktopSocket(endpoint, "cbk_pi", box, signal, async () => new Response(null, { status: 409 })),
		/could not open/,
	);
});

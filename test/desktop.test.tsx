import assert from "node:assert/strict";
import { it } from "node:test";
import { constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns, standIn } from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import { CubicleBox } from "../src/contract.ts";
import { DesktopViewer } from "../src/web/desktop.tsx";
import boxesWeb from "../src/web.tsx";

function unexpected(): never {
	throw new Error("Unexpected desktop operation");
}
it("gates desktop connections and completes an RFB handshake before showing Live", async (t) => {
	const session = ids.session("chat");
	const box = ids.thing("box", CubicleBox);
	let image = "debian-cloud";

	let socket: FakeSocket | undefined;
	class FakeSocket {
		binaryType = "";
		protocol = "";
		readyState = 0;
		onerror = () => {};
		onopen = () => {};
		onmessage = (_event: { data: ArrayBuffer }) => {};
		constructor() {
			socket = this;
		}
		send() {}
		close() {
			this.readyState = 3;
		}
		receive(bytes: number[]) {
			this.onmessage({ data: new Uint8Array(bytes).buffer });
		}
	}

	const page = await pageStandIns(
		{
			tree: {
				workspace: ids.workspace("pi"),
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [
					{
						workspace: session,
						kind: ids.kind("pi.sessions.session"),
						name: "Chat",
						things: [{ thing: box, kind: CubicleBox.name, name: "Current", ticks: ["read", "desktop"] }],
					},
				],
			},
			serve: [
				standIn(CubicleBox, () => ({
					status: constant("ready" as const),
					boxName: () => constant("roam-demo"),
					boxId: () => constant(""),
					org: () => constant(""),
					environment: () => constant(""),
					boxState: () => constant(""),
					size: () => constant(""),
					sshHost: () => constant(""),
					problem: () => constant(null),
					desktopInfo: async () => ({ managed: true, image, state: "running", name: "demo", id: "box" }),
					beginDesktop: async () => "wss://example.com/desktop",
					listeningPorts: unexpected,
					setEnvironment: unexpected,
					refresh: unexpected,
					start: unexpected,
					pause: unexpected,
					snapshot: unexpected,
					resize: unexpected,
					deletion: unexpected,
					awakeHolders: unexpected,
					keep: unexpected,
					deleteRemote: unexpected,
				})),
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "cubicle.boxes", facet: boxesWeb }],
			address: "/w/pi",
		},
		context,
	);
	try {
		const canvas = document.createElement("canvas");
		t.mock.method(Object.getPrototypeOf(canvas), "getContext", () => ({
			canvas,
			getImageData: () => null,
			drawImage: () => {},
			clearRect: () => {},
			putImageData: () => {},
		}));
		page.render(<DesktopViewer session={session} box={box} />);
		await page.screen.findByText(/Select a Debian Desktop/);
		assert.equal(page.screen.queryByText("Connect desktop"), null);
		image = "debian-desktop";
		await page.user.click(page.screen.getByRole("button", { name: "Refresh desktop status" }));
		const original = Object.getOwnPropertyDescriptor(globalThis, "WebSocket")!;
		Object.defineProperty(globalThis, "WebSocket", { value: FakeSocket, configurable: true });
		t.after(() => {
			Object.defineProperty(globalThis, "WebSocket", original);
		});
		await page.user.click(await page.screen.findByText("Connect desktop"));
		await waitFor(() => assert.ok(socket), { timeout: 1400 });
		assert.equal(page.screen.queryByText("Live"), null);
		assert.ok(socket);
		socket.readyState = 1;
		socket.onopen();
		// RFB 3.8, no additional authentication inside the ticketed relay, 640x480.
		socket.receive([...Buffer.from("RFB 003.008\n")]);
		socket.receive([1, 1]);
		socket.receive([0, 0, 0, 0]);
		socket.receive([2, 128, 1, 224, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0, 0, 0, 0, 1, 65]);
		await page.screen.findByText("Live");
		await page.user.click(page.screen.getByText("Disconnect"));
		await page.screen.findByText("Connect desktop");
		assert.equal(socket.readyState, 3);
	} finally {
		await page.close(context);
	}
});

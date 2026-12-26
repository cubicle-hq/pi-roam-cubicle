// Tests for `cubicleForwardsCarrier` (Pi Roam Port forwards backed by Cubicle Previews).

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as ctx, type PersonId } from "@earendil-works/pi-roam/v1";
import { Machine, type MachineId } from "@earendil-works/pi-roam/v1/environments";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import type { CubicleAccessRef, PreviewRecord } from "../src/server/access.ts";
import { cubicleForwardsCarrier, forwardIdForPort, portFromForwardId } from "../src/server/forwards.ts";

function fakeAccess() {
	const previews = new Map<number, PreviewRecord>();
	let generation = 0;
	const ref = {
		listPreviews: async () => [...previews.values()].map(({ port, url }) => ({ port, url })),
		openPreview: async ({ port }: { port: number }) => {
			const record: PreviewRecord = {
				port,
				url: `https://p${port}.preview.cubicle.sh`,
				browserUrl: `https://p${port}.preview.cubicle.sh/?token=tok-${port}-${++generation}`,
			};
			previews.set(port, record);
			return record;
		},
		closePreview: async ({ port }: { port: number }) => {
			previews.delete(port);
			return null;
		},
	} as unknown as CubicleAccessRef;

	/** Whether `link` still opens: Cubicle accepts only the token of the port's latest open. */
	const opens = (link: string | null) => [...previews.values()].some(({ browserUrl }) => browserUrl === link);

	return { ref, previews, opens };
}

describe("cubicleForwardsCarrier", () => {
	it("maps ForwardId to and from port numbers", () => {
		const id = forwardIdForPort(5173);
		assert.equal(id, "p5173");
		assert.equal(portFromForwardId(id), 5173);
		assert.equal(portFromForwardId("invalid" as never), undefined);
	});

	it("opens, lists, toggles public, and closes previews", async () => {
		const { ref } = fakeAccess();
		const carrier = cubicleForwardsCarrier(ref);
		const machine = "box-thing-1" as MachineId;
		const opened = { kind: "person" as const, person: "person-1" as PersonId };

		const created = await carrier.open(machine, { port: 3000, name: "Web app", public: false, opened }, ctx);
		assert.equal(created.forward, "p3000");
		assert.equal(created.port, 3000);
		assert.equal(created.name, "Web app");
		assert.equal(created.public, false);
		// The forward's url reaches agents through Pi's ports tool, so it carries no token.
		assert.equal(created.url, "https://p3000.preview.cubicle.sh");
		assert.equal(created.publicUrl, null);

		const listed = await carrier.read(machine, ctx);
		assert.equal(listed.status.kind, "ready");
		assert.equal(listed.forwards.length, 1);
		assert.equal(listed.forwards[0]?.name, "Web app");

		const pub = await carrier.setPublic(machine, { forward: created.forward, public: true }, ctx);
		assert.equal(pub.public, true);
		assert.equal(pub.publicUrl, "https://p3000.preview.cubicle.sh/?token=tok-3000-1");

		const unshared = await carrier.setPublic(machine, { forward: created.forward, public: false }, ctx);
		assert.equal(unshared.publicUrl, null);
		assert.notEqual(unshared.url, pub.publicUrl);
		assert.deepEqual((await carrier.read(machine, ctx)).forwards, [unshared]);
		const restarted = cubicleForwardsCarrier(ref);
		await assert.rejects(restarted.setPublic(machine, { forward: created.forward, public: true }, ctx));
		await carrier.close(machine, created.forward, ctx);
		const after = await carrier.read(machine, ctx);
		assert.equal(after.forwards.length, 0);
	});

	it("given an agent's tool asks for a public forward, refuses it and opens nothing", async () => {
		const { ref, previews } = fakeAccess();
		const carrier = cubicleForwardsCarrier(ref);
		const machine = ids.thing("box-thing-1", Machine);

		const opened = {
			kind: "agent" as const,
			session: ids.session("session-1"),
			conversation: ids.conversation("conversation-1"),
		};

		const webPort = 3000;

		await assert.rejects(carrier.open(machine, { port: webPort, public: true, opened }, ctx), /agents can't/);
		assert.equal(previews.size, 0);
	});

	it("given port 3000 forwarded and shared publicly, a second forward of port 3000 leaves the shared link opening", async () => {
		const { ref, opens } = fakeAccess();
		const carrier = cubicleForwardsCarrier(ref);
		const machine = ids.thing("box-thing-1", Machine);
		const person = { kind: "person" as const, person: ids.person("person-1") };
		const agent = { kind: "agent" as const, session: ids.session("s-1"), conversation: ids.conversation("c-1") };
		const webPort = 3000;

		const forwarded = await carrier.open(machine, { port: webPort, opened: person }, ctx);
		const shared = await carrier.setPublic(machine, { forward: forwarded.forward, public: true }, ctx);
		const again = await carrier.open(machine, { port: webPort, opened: agent }, ctx);

		assert.deepEqual(
			{ sharedLinkOpens: opens(shared.publicUrl), publicUrl: again.publicUrl },
			{ sharedLinkOpens: true, publicUrl: "https://p3000.preview.cubicle.sh/?token=tok-3000-1" },
		);
	});
});

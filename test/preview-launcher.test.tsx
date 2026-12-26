import assert from "node:assert/strict";
import { it } from "node:test";
import { constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns, standIn } from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import { CubicleBox, CubiclePreview } from "../src/contract.ts";
import { PortForm } from "../src/web/preview-launcher.tsx";
import boxesWeb from "../src/web.tsx";

function unexpected(): never {
	throw new Error("Unexpected preview operation");
}
it("prefers the chat Box, reopens its existing port and creates only new ports", async () => {
	const session = ids.session("chat");
	const box = ids.thing("box", CubicleBox);
	const existing = ids.thing("existing", CubiclePreview);
	const created = ids.thing("created", CubiclePreview);
	const opened: string[] = [];
	let scans = 0;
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
						makes: [CubiclePreview.name],
						things: [
							{
								thing: ids.thing("another", CubicleBox),
								kind: CubicleBox.name,
								name: "Another",
								ticks: ["read"],
							},
							{ thing: box, kind: CubicleBox.name, name: "Current", ticks: ["read", "ports"] },
							{ thing: existing, kind: CubiclePreview.name, name: "Preview", ticks: ["read"] },
						],
					},
				],
			},
			answers: ({ method }) => (method === "makeThing" ? { thing: created } : undefined),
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
					desktopInfo: unexpected,
					beginDesktop: unexpected,
					listeningPorts: async () => (++scans === 1 ? [3000, 5173] : [3000, 5173, 8081]),
					setEnvironment: unexpected,
					refresh: unexpected,
					start: unexpected,
					pause: unexpected,
					snapshot: unexpected,
					resize: unexpected,
					restart: unexpected,
					tryIt: unexpected,
					snapshots: unexpected,
					restore: unexpected,
					newBoxFrom: unexpected,
					reset: unexpected,
					deleteSnapshot: unexpected,
					deletion: unexpected,
					awakeHolders: unexpected,
					keep: unexpected,
					services: unexpected,
					restartService: unexpected,
					serviceLogs: unexpected,
					deleteRemote: unexpected,
				})),
				standIn(CubiclePreview, () => ({
					box: () => constant(box),
					port: () => constant(3000),
					path: () => constant("/"),
					url: () => constant(""),
					browserLink: () => constant(""),
					sharedUntil: () => constant(""),
					problem: () => constant(null),
					navigate: unexpected,
					refresh: unexpected,
					share: unexpected,
					stopSharing: unexpected,
					pageTitle: unexpected,
				})),
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "cubicle.boxes", facet: boxesWeb }],
			address: "/w/pi",
		},
		context,
	);
	try {
		page.render(<PortForm session={session} preferred={box} blocked={false} open={(thing) => opened.push(thing)} />);
		await page.screen.findByText("Opens the existing preview for this port.");
		const submit = page.screen.getByRole("button", { name: "Open preview" });
		await page.user.click(submit);
		await waitFor(() => assert.deepEqual(opened, [existing]));
		const picker = page.screen.getByRole("combobox", { name: "Port" });
		assert.equal(scans, 1);
		await page.user.click(page.screen.getByRole("button", { name: "Refresh listening ports" }));
		await page.screen.findByRole("option", { name: "8081" });
		await page.user.selectOptions(picker, "5173");
		await page.user.click(submit);
		await waitFor(() => assert.deepEqual(opened, [existing, created]));
		await page.user.selectOptions(picker, "manual");
		const input = page.screen.getByRole("textbox");
		await page.user.clear(input);
		await page.user.type(input, "65536");
		assert.ok(submit.hasAttribute("disabled"));
		await page.user.clear(input);
		await page.user.type(input, "8080");
		await page.user.click(submit);
		await waitFor(() => assert.deepEqual(opened, [existing, created, created]));
		const makes = page.log.calls.filter((call) => call.method === "makeThing");
		assert.equal(makes.length, 2);
		assert.deepEqual(makes[0]?.args, {
			kind: CubiclePreview.name,
			name: "Browser :5173",
			input: { box, port: 5173 },
		});
		assert.deepEqual(makes[1]?.args, {
			kind: CubiclePreview.name,
			name: "Browser :8080",
			input: { box, port: 8080 },
		});
	} finally {
		await page.close(context);
	}
});

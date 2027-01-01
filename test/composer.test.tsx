import assert from "node:assert/strict";
import { it } from "node:test";
import { IconButton } from "@earendil-works/elanor-react";
import { constant, BACKGROUND_CONTEXT as context, defineFacet } from "@earendil-works/pi-roam/v1";
import { AgentKind, ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { Components, ComputerIcon, componentOf } from "@earendil-works/pi-roam/v1/web";
import { SessionLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { ComposerFooterView } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import { CubicleBox } from "../src/contract.ts";
import boxesWeb from "../src/web.tsx";

function unexpected(): never {
	throw new Error("Unexpected call");
}
it("shows the remote Cubicle name and keeps the location picker when the chat moves", async () => {
	const session = ids.session("chat");
	const machine = ids.thing("box", CubicleBox);
	const folder = ids.folder("/home/cubicle");
	const location = standInValue({ machine, folder });
	let clicks = 0;
	const picker = defineFacet((_host, self) =>
		self.contribute(Components, [
			componentOf(SessionLocation, () => (
				<IconButton aria-label="Location" data-sessions-location="" onClick={() => clicks++}>
					<ComputerIcon />
				</IconButton>
			)),
		]),
	);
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
						things: [
							{ thing: ids.thing("agent"), kind: AgentKind.name, name: "Agent", ticks: ["read"] },
							{ thing: machine, kind: CubicleBox.name, name: "Local alias", ticks: ["edit", "read"] },
						],
					},
				],
			},
			serve: [
				standIn(AgentKind, ({ self }) => ({
					main: constant(ROOT_MAIN),
					location: location.watch(self),
					settings: constant({ rows: [], moreAfter: false }),
					conversations: constant({ rows: [], moreAfter: false }),
					subagents: constant({ rows: [], moreAfter: false }),
					archivedSubagents: constant({ rows: [], moreAfter: false }),
					model: constant(null),
					setModel: unexpected,
					moveLocation: unexpected,
					setCompaction: unexpected,
					setMain: unexpected,
					addAgent: unexpected,
					setTools: unexpected,
					archiveAgent: unexpected,
				})),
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
					listeningPorts: unexpected,
					setEnvironment: unexpected,
					refresh: unexpected,
					start: unexpected,
					pause: unexpected,
					snapshot: unexpected,
					deleteRemote: unexpected,
				})),
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [
				{ name: "cubicle.boxes", facet: boxesWeb },
				{ name: "test.picker", facet: picker },
			],
			address: "/w/pi",
		},
		context,
	);
	try {
		page.render(
			<ComposerFooterView
				BuiltIn={({ pickers, location, figures }) => (
					<>
						{pickers}
						{location}
						{figures}
					</>
				)}
				pickers="Model"
				figures="Cost"
				location={<SessionLocation session={session} look="icon" />}
			/>,
		);
		assert.ok(await page.screen.findByText("roam-demo"));
		const badge = document.querySelector("[data-cubicle-location]");
		assert.ok(badge);
		assert.ok(badge.querySelector("[data-cubicle-logo]"));
		assert.equal(badge.textContent, "roam-demo");
		await page.user.click(page.screen.getByRole("button", { name: "Location" }));
		assert.equal(clicks, 1);
		location.set({ machine: ids.thing("other", CubicleBox), folder });
		await waitFor(() => assert.ok(!document.querySelector("[data-cubicle-location]")));
		assert.ok(page.screen.getByRole("button", { name: "Location" }));
	} finally {
		await page.close(context);
	}
});

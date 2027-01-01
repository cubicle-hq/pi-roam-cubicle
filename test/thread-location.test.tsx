import assert from "node:assert/strict";
import { it } from "node:test";
import {
	allow,
	constant,
	BACKGROUND_CONTEXT as context,
	defineFacet,
	ordered,
	plugin,
	Translations,
} from "@earendil-works/pi-roam/v1";
import { Machine, MachineRow, Machines } from "@earendil-works/pi-roam/v1/environments";
import { Files } from "@earendil-works/pi-roam/v1/files";
import { AgentKind, ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns, standIn, standInRows } from "@earendil-works/pi-roam/v1/testing/page";
import { Components, componentOf } from "@earendil-works/pi-roam/v1/web";
import { CommandGroup, CommandItem } from "@earendil-works/pi-roam/v1/web/commands";
import { LocationPage, useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { waitFor } from "@testing-library/dom";
import { type ReactNode, useState } from "react";
import { CubicleBox } from "../src/contract.ts";
import { ThreadLocation } from "../src/web/thread-location.tsx";
import boxesWeb from "../src/web.tsx";

function unexpected(): never {
	throw new Error("Unexpected call");
}

it("uses the selected or newly created Box home for the originating conversation or draft", async () => {
	const session = ids.session("thread");
	const machine = ids.thing("box", CubicleBox);
	const home = ids.folder("/srv/workspace");
	const rows = standInRows("machines", ordered(MachineRow, { key: ["machine"] }), [
		{ machine, name: "work", sortName: "work", access: "use", agentsWork: true, status: "ready" },
	]);
	const reads: unknown[] = [];
	const moves: unknown[] = [];
	const labels = plugin("pi.sessions").messages({ en: { machineHeading: "Machine" } });
	const coding = plugin("pi.coding").messages({ en: { whereTitle: "Where" } });
	const choices: unknown[] = [];
	const created = ids.thing("created", CubicleBox);
	const picker = defineFacet((_host, self) => {
		self.contribute(Translations, labels.translations);
		self.contribute(Components, [
			componentOf(LocationPage, () => (
				<CommandGroup title={labels.message("machineHeading")}>
					<CommandItem key={machine} title="work" onContinue={unexpected} />
				</CommandGroup>
			)),
			componentOf(CommandItem, ({ title, hint, onPick }) => {
				const [next, setNext] = useState<ReactNode>();
				return (
					next ?? (
						<button
							type="button"
							onClick={() => {
								const result = onPick?.();
								if (result && "page" in result) setNext(result.page);
							}}
						>
							{title} {hint}
						</button>
					)
				);
			}),
		]);
	});
	function TestPicker() {
		const [page, setPage] = useState<ReactNode>();
		const agent = useSessionAgent(session, []);
		if (agent.kind !== "ready" || !agent.held.can.configure) return null;
		return (
			<>
				<ThreadLocation
					session={session}
					conversation={ROOT_MAIN}
					value={{ machine: ids.thing("device", Machine), folder: ids.folder("/local") }}
					open={({ page }) => setPage(page)}
					configure={agent.held.can.configure}
				/>
				{page}
			</>
		);
	}
	function DraftPicker() {
		return (
			<CommandGroup title={coding.message("whereTitle")}>
				<CommandItem
					title="Choose a folder…"
					onPick={() => ({
						page: (
							<LocationPage
								workspace={ids.workspace("pi")}
								value={null}
								onChange={(choice) => choices.push(choice)}
							/>
						),
					})}
				/>
			</CommandGroup>
		);
	}
	const page = await pageStandIns(
		{
			tree: {
				workspace: ids.workspace("pi"),
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				makes: [CubicleBox.name],
				things: [{ thing: machine, kind: CubicleBox.name, name: "work", ticks: ["read"] }],
				children: [
					{
						workspace: session,
						kind: ids.kind("pi.sessions.session"),
						name: "Fix Café – Login #42!",
						things: [
							{ thing: ids.thing("agent"), kind: AgentKind.name, name: "Agent", ticks: ["read", "configure"] },
						],
					},
				],
			},
			answers: ({ method }) => (method === "makeThing" ? { thing: created } : undefined),
			serve: [
				standIn(AgentKind, () => ({
					main: constant(ROOT_MAIN),
					location: constant(null),
					settings: constant({ rows: [], moreAfter: false }),
					conversations: constant({ rows: [], moreAfter: false }),
					subagents: constant({ rows: [], moreAfter: false }),
					archivedSubagents: constant({ rows: [], moreAfter: false }),
					model: constant(null),
					setModel: unexpected,
					moveLocation: async (args) => {
						moves.push(args);
						return null;
					},
					setCompaction: unexpected,
					setMain: unexpected,
					addAgent: unexpected,
					setTools: unexpected,
					archiveAgent: unexpected,
				})),

				rows,
				{
					serve(host) {
						host.serve(
							Machines,
							(_params, _principal, _admitted, self) => ({ machines: rows.list(self, "machines").value }),
							{ admit: () => constant(allow({})) },
						);
						host.serve(
							Files,
							(params) => {
								reads.push(params);
								return {
									home: constant({ kind: "found" as const, home, scratch: home }),
									access: constant({ kind: "use" as const }),
									refresh: unexpected,
									folder: unexpected,
									makeFolder: unexpected,
									nearestFolder: unexpected,
									info: unexpected,
									search: unexpected,
									complete: unexpected,
									read: unexpected,
									download: unexpected,
									upload: unexpected,
									attach: unexpected,
									entry: unexpected,
									page: unexpected,
								};
							},
							{ admit: () => constant(allow({ access: "use" as const })) },
						);
					},
				},
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [
				{ name: "cubicle.boxes", facet: boxesWeb },
				{ name: "pi.sessions", facet: picker },
				{
					name: "pi.coding",
					facet: defineFacet((_host, self) => self.contribute(Translations, coding.translations)),
				},
			],
			address: "/w/pi",
		},
		context,
	);
	try {
		page.render(
			<>
				<TestPicker />
				<DraftPicker />
			</>,
		);
		await page.user.click(await page.screen.findByRole("button", { name: "Change location" }));
		const choice = await page.screen.findByRole("button", { name: /work Home/ });
		await page.user.click(await page.screen.findByRole("button", { name: "Create a Cubicle Box…" }));
		const field = await page.screen.findByRole("textbox", { name: "Box name" });
		assert.equal((field as HTMLInputElement).value, "fix-cafe-login-42");
		await page.user.clear(field);
		assert.equal((field as HTMLInputElement).value, "");
		await page.user.click(page.screen.getByRole("button", { name: "Cancel" }));
		assert.deepEqual(reads, []);
		assert.deepEqual(moves, []);
		await page.user.click(choice);
		await waitFor(() => assert.equal(moves.length, 1));
		assert.deepEqual(reads, [{ workspace: session, machine }]);
		assert.deepEqual(moves, [{ conversation: ROOT_MAIN, location: { machine, folder: home } }]);
		await page.user.click(await page.screen.findByRole("button", { name: "Choose a folder…" }));
		await waitFor(() => assert.equal(page.screen.getAllByRole("button", { name: /work Home/ }).length, 2));
		await page.user.click(page.screen.getAllByRole("button", { name: /work Home/ })[1]!);
		await waitFor(() => assert.deepEqual(choices, [{ kind: "folder", location: { machine, folder: home } }]));
		await page.user.click(page.screen.getAllByRole("button", { name: "Create a Cubicle Box…" })[1]!);
		await page.user.click(await page.screen.findByRole("button", { name: "Create Box" }));
		await waitFor(() =>
			assert.deepEqual(choices[1], { kind: "folder", location: { machine: created, folder: home } }),
		);
		assert.equal(moves.length, 1);
	} finally {
		await page.close(context);
	}
});

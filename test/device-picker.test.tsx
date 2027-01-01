import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, defineFacet, plugin, Translations } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { Components, componentOf } from "@earendil-works/pi-roam/v1/web";
import { CommandGroup, CommandItem } from "@earendil-works/pi-roam/v1/web/commands";
import { waitFor } from "@testing-library/dom";
import { CubicleBox } from "../src/contract.ts";
import { suggestedBoxName } from "../src/web/device-picker.tsx";
import boxesWeb from "../src/web.tsx";

const labels = plugin("pi.sessions").messages({ en: { machineHeading: "Machine", folders: "Folders" } });
const picker = defineFacet((_host, self) => {
	self.contribute(Translations, labels.translations);
	self.contribute(Components, [
		componentOf(CommandItem, ({ title, hint, onPick }) => (
			<button type="button" onClick={onPick}>
				{title} {hint}
			</button>
		)),
	]);
});

it("opens the Cubicle create form only from the machine group", async () => {
	const page = await pageStandIns(
		{
			tree: {
				workspace: ids.workspace("pi"),
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				makes: [CubicleBox.name],
			},
			kinds: [CubicleBox],
			answers: ({ method }) => (method === "makeThing" ? { thing: ids.thing("newbox", CubicleBox) } : undefined),
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [
				{ name: "cubicle.boxes", facet: boxesWeb },
				{ name: "pi.sessions", facet: picker },
			],
			address: "/w/pi",
		},
		context,
	);
	try {
		page.render(
			<>
				<CommandGroup title={labels.message("folders")}>Home</CommandGroup>
				<CommandGroup title={labels.message("machineHeading")}>This device</CommandGroup>
			</>,
		);
		const create = await page.screen.findByRole("button", { name: "Create a Cubicle Box…" });
		assert.equal(create.closest('[role="group"]')?.textContent?.includes("This device"), true);
		page.behavior.setMakes(ids.workspace("pi"), []);
		await waitFor(() => assert.ok(!page.screen.queryByText("Create a Cubicle Box…")));
		page.behavior.setMakes(ids.workspace("pi"), [CubicleBox.name]);
		await page.user.click(await page.screen.findByRole("button", { name: "Create a Cubicle Box…" }));
		assert.ok(await page.screen.findByRole("table", { name: "Cubicle Box" }));
		const dialog = page.screen.getByRole("dialog", { name: "Create a Cubicle Box" });
		await waitFor(() => assert.ok(document.activeElement === dialog));
		await page.user.tab();
		assert.ok(document.activeElement === page.screen.getByRole("textbox", { name: "Box name" }));
		await page.user.type(page.screen.getByRole("textbox", { name: "Box name" }), "demo");
		await page.user.click(page.screen.getByRole("button", { name: "Create Box" }));
		await waitFor(() => assert.ok(!page.screen.queryByRole("dialog")));
		const calls = page.log.calls.filter((call) => call.method === "makeThing");
		assert.equal(calls.length, 1);
		assert.equal(calls[0]?.params.workspace, ids.workspace("pi"));
		assert.deepEqual(calls[0]?.args, {
			kind: CubicleBox.name,
			name: "demo",
			input: { mode: "create", boxName: "demo" },
		});
	} finally {
		await page.close(context);
	}
});

it("keeps suggestions valid at the length limit and falls back for unusable titles", () => {
	assert.equal(suggestedBoxName("💡 !"), "");
	assert.equal(suggestedBoxName(`${"x".repeat(62)} more`), "x".repeat(62));
	assert.equal(suggestedBoxName("A".repeat(80)), "a".repeat(63));
});

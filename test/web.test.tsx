// Page test for `BoxMake` using Pi Roam's page stand-ins (`/v1/testing/page`).

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { FileCard, Menu } from "@earendil-works/elanor-react";
import { constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn } from "@earendil-works/pi-roam/v1/testing/page";
import type { MakeState } from "@earendil-works/pi-roam/v1/web";
import { waitFor, within } from "@testing-library/dom";
import { createRef, useState } from "react";
import { CubicleAccount, type CubicleBoxInput, CubiclePreview, type ProxyEnvironment } from "../src/contract.ts";
import { AccountSettings } from "../src/web/account-settings.tsx";
import { CopyField, Resources } from "../src/web/box-components.tsx";
import { BoxMake } from "../src/web/box-make.tsx";
import { PreviewIcon } from "../src/web/preview-icon.tsx";
import { PreviewTab } from "../src/web/preview-tab.tsx";
import { PreviewHistory, PreviewZoom } from "../src/web/preview-view.tsx";
import { Projects } from "../src/web/projects.tsx";
import boxesWeb from "../src/web.tsx";

const pi = ids.workspace("pi");

const agent: ProxyEnvironment = {
	name: "agent",
	directSecrets: 0,
	plainVariables: 1,
	rules: [
		{ name: "TOKEN", mode: "reference", auth: "bearer", hosts: ["api.example.com"], methods: [], paths: [] },
		{
			name: "APP_KEY",
			mode: "automatic",
			auth: "x-api-key",
			hosts: ["other.example.com"],
			methods: ["POST"],
			paths: ["/v1/run"],
		},
	],
};
function unexpected(): never {
	throw new Error("Unexpected account call");
}
let page: PageStandIns;
beforeEach(async () => {
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [{ thing: ids.thing("account"), kind: CubicleAccount.name, name: "Cubicle", ticks: ["manage"] }],
			},
			serve: [
				standIn(CubicleAccount, () => ({
					controllerUrl: () => constant("https://controller.example.com"),
					configured: () => constant(true),
					org: () => constant("studio"),
					managedFingerprint: () => constant(""),
					expiresAt: () => constant(""),
					sshIdentityFile: () => constant(""),
					defaultSize: () => constant("default" as const),
					defaultBaseImage: () => constant("" as const),
					gatewayFingerprint: () => constant(""),
					problem: () => constant(null),
					secretOwner: () => constant(true),
					secretExpiry: () => constant(""),
					authorizeSecrets: unexpected,
					revokeSecrets: unexpected,
					publish: unexpected,
					sources: async () => [],
					beginConnect: unexpected,
					pollConnect: unexpected,
					rotateKey: unexpected,
					checkConnection: unexpected,
					configure: unexpected,
					disconnect: unexpected,
					listRemoteBoxes: unexpected,
					changeRemoteBox: unexpected,
					clearGatewayTrust: unexpected,
					listEnvironments: async () => [agent, { ...agent, name: "mixed", directSecrets: 1 }],
				})),
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "cubicle.boxes", facet: boxesWeb }],
			address: `/w/${pi}`,
		},
		context,
	);
});
afterEach(() => page.close(context));

it("shows one status and the full copyable ID alongside the resource diagram", async () => {
	const id = "96685bde-6a44-4417-954c-dd9659236259";
	page.render(
		<>
			<Resources size="default" state="running" />
			<CopyField label="Box ID" value={id} />
		</>,
	);
	assert.equal((await page.screen.findByText("Running")).querySelectorAll("rect").length, 13);
	assert.equal(page.screen.getByText("4 vCPU").previousElementSibling?.childElementCount, 4);
	assert.equal(page.screen.getByText("8 GiB").previousElementSibling?.childElementCount, 8);
	assert.equal(page.screen.getByText(id).tagName, "CODE");
	assert.equal(page.screen.queryByText("default"), null);
});

it("shows only the per-minute active rate for each Box size", async () => {
	page.render(
		<div>
			{["small", "default", "large", "xlarge"].map((size) => (
				<Resources key={size} size={size} />
			))}
		</div>,
	);
	assert.deepEqual(
		(await page.screen.findAllByText(/while running/)).map((el) => el.textContent),
		[
			"$0.0002/min while running",
			"$0.0004/min while running",
			"$0.0008/min while running",
			"$0.0016/min while running",
		],
	);
});

describe("BoxMake", () => {
	it("shows authorized destinations, excludes mixed secrets and submits only the selected name", async () => {
		const states: MakeState<CubicleBoxInput>[] = [];
		page.render(
			<BoxMake
				blocked={false}
				workspace={pi}
				onState={(s) => {
					states.push(s);
				}}
			/>,
		);
		await page.user.click(await page.screen.findByRole("button", { name: "Browse Environments" }));
		const picker = await page.screen.findByRole("combobox", { name: "Proxied secrets" });
		assert.equal(page.screen.queryByRole("option", { name: "mixed" }), null);
		await page.user.selectOptions(picker, "agent");
		assert.ok(page.screen.getByText(/other.example.com · POST · \/v1\/run/));
		assert.ok(page.screen.getByText(/Every process/));
		assert.ok(page.screen.getByText(/placeholder/));
		await waitFor(() =>
			assert.deepEqual(states.at(-1), {
				kind: "ready",
				name: "",
				input: { mode: "create", environment: "agent", proxyOnly: true },
			}),
		);
		await page.user.selectOptions(picker, "");
		await waitFor(() => assert.deepEqual(states.at(-1), { kind: "ready", name: "", input: { mode: "create" } }));
	});
	it("creates a new Box using account defaults and validates idle time", async () => {
		const states: MakeState<CubicleBoxInput>[] = [];
		page.render(
			<BoxMake
				blocked={false}
				onState={(s) => {
					states.push(s);
				}}
				workspace={pi}
			/>,
		);

		await waitFor(() => assert.equal(states.at(-1)?.kind, "ready"));
		await page.screen.findByText("$0.0004/min while running");
		assert.equal((document.querySelector("[data-cubicle-box-image]") as HTMLSelectElement).value, "debian-desktop");
		const initial = states.at(-1);
		if (initial?.kind === "ready") {
			assert.deepEqual(initial.input, { mode: "create" });
		}

		assert.ok(!page.screen.queryByRole("combobox", { name: "Setup" }));
		const idle = page.screen.getByRole("textbox", { name: "Auto-pause" });
		await page.user.type(idle, "59");
		await waitFor(() => assert.equal(states.at(-1)?.kind, "missing"));
		await page.user.clear(idle);
		await page.user.type(idle, "120");
		await waitFor(() =>
			assert.deepEqual(states.at(-1), {
				kind: "ready",
				name: "",
				input: { mode: "create", pauseOnIdleSeconds: 120 },
			}),
		);
	});
});

describe("AccountSettings", () => {
	it("keeps the active connection accessible and saves defaults separately from credentials", async () => {
		const changes: unknown[] = [];
		let disconnected = false;
		let checked = 0;
		let listed = 0;
		const actions: unknown[] = [];
		let boxState = "running";
		const manage = {
			checkConnection: async () => {
				checked++;
			},
			changeRemoteBox: async (args: { change: { kind: string } }) => {
				actions.push(args);
				if (args.change.kind === "pause") boxState = "paused";
				if (args.change.kind === "start") boxState = "running";
			},
			listRemoteBoxes: async () => {
				listed++;
				return [
					{
						name: "dev-box",
						org: "studio",
						state: boxState,
						size: "default",
						id: "hidden-id",
						environment: "pi-proxy-check",
					},
					{ name: "unassigned", org: "studio", state: "paused", size: "default", id: "unassigned-id" },
				];
			},

			configured: constant(true),
			org: constant("studio"),
			controllerUrl: constant("https://api.cubicle.sh"),
			gatewayFingerprint: constant("SHA256:example"),
			configure: async (args: unknown) => {
				changes.push(args);
			},
			disconnect: async () => {
				disconnected = true;
			},
		};
		const props = { held: { can: { manage } }, readOnly: false } as unknown as Parameters<typeof AccountSettings>[0];
		page.render(<AccountSettings {...props} />);
		const disconnect = await page.screen.findByRole("button", { name: "Disconnect" });
		assert.equal(disconnect.closest("section"), page.screen.getByText("Connected").closest("section"));
		assert.ok(page.screen.getAllByText("Organization").length);
		assert.ok(page.screen.getByText("studio"));
		assert.equal(page.screen.queryByText("Controller URL"), null);
		assert.equal(page.screen.queryByText("https://api.cubicle.sh"), null);
		const defaults = page.screen.getByRole("table", { name: "Default Box Settings" });
		for (const label of ["Size", "Base image"]) {
			const control = page.screen.getByRole("combobox", { name: label });
			assert.equal(control.closest("table"), defaults);
			assert.equal(control.closest("tr")?.querySelector("th")?.textContent, label);
		}

		assert.equal(
			(document.querySelector("[data-cubicle-default-size]") as HTMLSelectElement).selectedOptions[0]?.text,
			"Medium",
		);
		assert.equal(
			(document.querySelector("[data-cubicle-default-image]") as HTMLSelectElement).value,
			"debian-desktop",
		);
		assert.ok(page.screen.getByText("$0.0004/min while running"));
		const boxRow = within((await page.screen.findByText("dev-box")).closest("tr")!);
		const boxes = within(page.screen.getByRole("table", { name: "Pi Roam Boxes" }));
		assert.deepEqual(
			boxes.getAllByRole("columnheader").map((h) => h.textContent),
			["Box", "Project", "Size", "Status", "Actions"],
		);
		assert.equal(boxRow.getByRole("rowheader").textContent, "dev-box");
		assert.equal(boxRow.getAllByRole("cell")[0]?.textContent, "pi-proxy-check");
		assert.equal(boxes.getByText("unassigned").closest("tr")?.cells[1]?.textContent, "—");
		assert.ok(boxRow.getByTitle("Project: pi-proxy-check").querySelector("svg"));
		assert.equal(boxRow.queryByText("Medium"), null);
		assert.equal(boxRow.getByText("4 vCPU").previousElementSibling?.childElementCount, 4);
		assert.equal(boxRow.getByText("8 GiB").previousElementSibling?.childElementCount, 8);
		assert.equal(page.screen.queryByText("hidden-id"), null);
		assert.equal(page.screen.queryByText("Check connection"), null);
		assert.equal(page.screen.queryByText("Show Boxes"), null);
		assert.ok(page.screen.getByRole("table", { name: "SSH keys and gateway" }));
		assert.equal(page.screen.getByText("API key and SSH identity").closest("details"), null);
		assert.equal(checked, 1);
		assert.equal(listed, 1);
		await page.user.click(page.screen.getByRole("button", { name: "Refresh Boxes" }));
		await waitFor(() => assert.equal(listed, 2));
		await page.screen.findByText("dev-box");
		window.dispatchEvent(new window.Event("focus"));
		await waitFor(() => assert.equal(checked, 3));
		assert.equal(listed, 3);
		const openActions = async () => {
			const trigger = await page.screen.findByRole("button", { name: "Actions for dev-box" });
			assert.equal(page.screen.queryByRole("button", { name: /^(Pause|Start|Rename)/ }), null);
			await page.user.click(trigger);
			return within(page.screen.getByRole("dialog", { name: "Actions for dev-box" }));
		};
		const running = await openActions();
		const settings = within(running.getByRole("table"));
		assert.ok(settings.getByText("pi-proxy-check"));
		assert.ok(settings.getByText("4 vCPU"));
		assert.equal(
			running.getByRole("link", { name: "Open in Cubicle" }).getAttribute("href"),
			"https://app.cubicle.sh/boxes?org=studio&box=hidden-id",
		);
		assert.equal(running.queryByText(/Use 1–63/), null);
		assert.equal(actions.length, 0);
		await page.user.click(running.getByRole("button", { name: "Pause" }));
		const paused = await openActions();
		await page.user.click(paused.getByRole("button", { name: "Start" }));
		const modal = await openActions();
		const input = modal.getByRole("textbox", { name: "Box name" });
		assert.equal(modal.queryByRole("button", { name: "Rename" }), null);
		assert.ok(modal.getByRole("button", { name: "Close" }));
		await page.user.clear(input);
		const rename = modal.getByRole("button", { name: "Rename" }) as HTMLButtonElement;
		await page.user.type(input, "Bad name");
		assert.equal(rename.disabled, true);
		await page.user.clear(input);
		await page.user.type(input, "build-box");
		await page.user.click(rename);
		await waitFor(() => assert.equal(actions.length, 3));
		const target = { id: "hidden-id", org: "studio", name: "dev-box" };
		assert.deepEqual(actions, [
			{ ...target, change: { kind: "pause" } },
			{ ...target, change: { kind: "start" } },
			{ ...target, change: { kind: "rename", name: "build-box" } },
		]);
		await page.screen.findByText("dev-box");
		await page.user.type(page.screen.getByLabelText("API key"), "draft");
		await page.user.selectOptions(
			document.querySelector("[data-cubicle-default-size]") as HTMLSelectElement,
			"small",
		);
		assert.ok(page.screen.getByText("$0.0002/min while running"));
		assert.ok(page.screen.getByText("2 vCPU"));
		assert.ok(page.screen.getByText("4 GiB"));
		await page.user.click(await page.screen.findByRole("button", { name: "Save defaults" }));
		await waitFor(() => assert.deepEqual(changes, [{ defaultSize: "small", defaultBaseImage: "" }]));
		await page.user.click(page.screen.getByRole("button", { name: "Save connection" }));
		await waitFor(() => assert.deepEqual(changes[1], { apiKey: "draft", org: "studio", sshIdentityFile: "" }));
		await page.user.click(disconnect);
		await waitFor(() => assert.ok(disconnected));
	});

	it("shows a short approval code, polls while pending without requesting deletion", async () => {
		let polls = 0;
		const manage = {
			controllerUrl: constant("https://controller.example.com"),
			configured: constant(false),
			beginConnect: async (args: { allowDelete: boolean; allowEnvironments: boolean }) => {
				assert.equal(args.allowDelete, false);
				assert.equal(args.allowEnvironments, true);
				return { userCode: "ABCD-1234", url: "https://example.test/approve", interval: 100 };
			},
			pollConnect: async ({ userCode }: { userCode: string }) => {
				assert.equal(userCode, "ABCD-1234");
				return ++polls === 2;
			},
		};
		const props = { held: { can: { manage } }, readOnly: false } as unknown as Parameters<typeof AccountSettings>[0];
		page.render(<AccountSettings {...props} />);
		const controller = await page.screen.findByText("https://controller.example.com");
		assert.ok(controller.closest("[data-cubicle-rows]"));
		assert.ok(controller.closest("li")?.querySelector("button"));
		assert.equal(page.screen.queryByRole("checkbox"), null);
		await page.user.click(await page.screen.findByRole("button", { name: "Connect Cubicle" }));
		const link = await page.screen.findByRole("link", { name: "Open Cubicle" });
		assert.equal(link.getAttribute("href"), "https://example.test/approve");
		assert.ok(page.screen.getByText("ABCD-1234"));
		await waitFor(() => assert.ok(!page.screen.queryByText("ABCD-1234")));
		assert.equal(polls, 2);
	});
});

it("previews dotenv locally, sends only selected keys and keeps manually edited destinations", async () => {
	const changes: unknown[] = [];
	const manage = {
		configured: constant(true),
		org: constant("studio"),
		controllerUrl: constant("https://controller.example.com"),
		managedFingerprint: constant("verified"),
		gatewayFingerprint: constant("SHA256:example"),
		checkConnection: async () => null,
		listRemoteBoxes: async () => [],
		secretOwner: constant(true),
		secretExpiry: constant("2099-01-01T00:00:00Z"),
		listEnvironments: async () => [],
		sources: async () => [],
		publish: async (args: unknown) => {
			changes.push(args);
			return { ...agent, name: "pi-demo" };
		},
	};
	const props = { held: { can: { manage } }, readOnly: false } as unknown as Parameters<typeof AccountSettings>[0];
	page.render(
		<div data-things-thing-settings="here">
			<div data-things-head="">
				<h2>Cubicle</h2>
			</div>
			<div>
				<AccountSettings {...props} />
			</div>
		</div>,
	);
	const controller = await page.screen.findByText("https://controller.example.com");
	assert.ok(controller.closest("[data-cubicle-rows]")?.contains(page.screen.getByText("studio")));
	const renew = await page.screen.findByRole("button", { name: "Renew connection" });
	const header = page.screen.getByRole("heading", { name: "Cubicle" }).parentElement;
	assert.ok(header);
	assert.ok(header.contains(renew));
	assert.ok(header.contains(page.screen.getByText("Connected")));
	assert.ok(page.screen.getByText(/Pi Roam verifies the gateway/));
	assert.equal(page.screen.queryByText("Rotate SSH key"), null);
	assert.equal(page.screen.queryByText("Clear saved gateway key"), null);
	assert.ok(!header.contains(controller));
	assert.ok(renew.nextElementSibling === page.screen.getByRole("button", { name: "Disconnect" }));
	await page.user.click(await page.screen.findByRole("button", { name: "New project" }));
	await page.user.type(await page.screen.findByRole("textbox", { name: "Project" }), "demo");
	const file = new window.File(["ANTHROPIC_API_KEY=sample\nUNRELATED=keep-local"], ".env");
	Object.defineProperty(file, "text", { value: async () => "ANTHROPIC_API_KEY=sample\nUNRELATED=keep-local" });
	await page.user.upload(page.screen.getByLabelText("Import .env"), file);
	const offered = await page.screen.findByRole("checkbox", { name: /ANTHROPIC_API_KEY/ });
	assert.equal((offered as HTMLInputElement).checked, false);
	await page.user.click(offered);
	const automatic = page.screen.getByRole("checkbox", {
		name: "Auto-inject on matching requests",
		checked: false,
	});
	const info = page.screen.getByRole("button", { name: "About automatic key injection" });
	await page.user.hover(info);
	assert.ok(await page.screen.findByText(/HTTPS host, URL path and HTTP method match.*header or a key reference/));
	await page.user.unhover(info);
	await page.user.click(automatic);
	assert.ok(page.screen.getByText(/Every process/));
	await page.user.click(automatic);
	const host = page.screen.getByDisplayValue("api.anthropic.com");
	await page.user.clear(host);
	await page.user.type(host, "api.example.org");
	await page.user.type(page.screen.getByLabelText("Variable name"), "_ALT");
	await page.user.click(page.screen.getByRole("button", { name: "Create project" }));
	await waitFor(() => assert.equal(changes.length, 1));
	assert.deepEqual(changes[0], {
		project: "pi-demo",
		org: "studio",
		endpoint: "https://controller.example.com",
		create: true,
		changes: [
			{
				rule: {
					name: "ANTHROPIC_API_KEY_ALT",
					mode: "reference",
					auth: "x-api-key",
					hosts: ["api.example.org"],
					paths: [],
					methods: [],
				},
				input: { value: "sample" },
			},
		],
	});
	assert.equal(page.screen.queryByDisplayValue("sample"), null);
	assert.ok(await page.screen.findByRole("table", { name: "Keys for pi-demo" }));
	assert.equal(page.screen.queryByRole("textbox", { name: "Project" }), null);
});

it("groups hosts by key and stages removal only for the chosen row", async () => {
	const manage = {
		configured: constant(true),
		org: constant("studio"),
		controllerUrl: constant("https://controller.example.com"),
		managedFingerprint: constant("verified"),
		checkConnection: async () => null,
		listRemoteBoxes: async () => [],
		secretOwner: constant(true),
		secretExpiry: constant("2099-01-01T00:00:00Z"),
		listEnvironments: async () => [{ ...agent, name: "pi-demo", plainVariables: 0, boxCount: 0 }],
		sources: async () => [],
		publish: unexpected,
	};
	const props = { held: { can: { manage } }, readOnly: false } as unknown as Parameters<typeof AccountSettings>[0];
	page.render(<AccountSettings {...props} />);
	assert.ok(await page.screen.findByRole("button", { name: "Renew connection" }));
	const table = await page.screen.findByRole("table", { name: "Keys for pi-demo" });
	assert.equal(page.screen.queryByRole("textbox", { name: "Project" }), null);
	assert.equal(page.screen.queryByText("No Boxes attached"), null);
	assert.equal(table.querySelectorAll("tbody tr").length, 2);
	const remove = page.screen.getByRole("button", { name: "Remove TOKEN" });
	assert.ok(remove.querySelector("svg"));
	assert.ok(page.screen.getByRole("button", { name: "Edit TOKEN" }).querySelector("svg"));
	assert.equal(remove.closest("tr"), page.screen.getByText("api.example.com").closest("tr"));
	await page.user.click(remove);
	assert.ok(page.screen.getByRole("dialog", { name: "Remove" }));
	const save = page.screen.getByRole("button", { name: "Save selected keys (1)" }) as HTMLButtonElement;
	assert.equal(save.disabled, true);
	await page.user.click(page.screen.getByRole("checkbox", { name: /Apply the selected changes/ }));
	assert.equal(save.disabled, false);
	await page.user.click(page.screen.getByRole("button", { name: "Cancel" }));
	assert.equal((remove as HTMLButtonElement).disabled, false);
});

it("starts a separate approval when Manage keys is switched on", async () => {
	const manage = {
		configured: constant(true),
		org: constant("studio"),
		controllerUrl: constant("https://controller.example.com"),
		managedFingerprint: constant("verified"),
		secretOwner: constant(true),
		secretExpiry: constant(""),
		checkConnection: async () => null,
		listRemoteBoxes: async () => [],
		authorizeSecrets: async () => ({ userCode: "KEYS-1234", url: "https://example.test/approve", interval: 60000 }),
	};
	const props = { held: { can: { manage } }, readOnly: false } as unknown as Parameters<typeof AccountSettings>[0];
	page.render(<AccountSettings {...props} />);
	const toggle = await page.screen.findByRole("switch", { name: "Manage keys", checked: false });
	assert.equal(page.screen.queryByText("New project"), null);
	await page.user.click(toggle);
	assert.ok(await page.screen.findByText("KEYS-1234"));
	await page.user.click(page.screen.getByRole("button", { name: "Cancel" }));
	assert.ok(await page.screen.findByRole("switch", { name: "Manage keys", checked: false }));
});

it("turns off key editing without disconnecting the Cubicle account", async () => {
	let revoked = 0;
	const manage = {
		listEnvironments: async () => [],
		sources: async () => [],
		configured: constant(true),
		org: constant("studio"),
		controllerUrl: constant("https://controller.example.com"),
		managedFingerprint: constant("verified"),
		secretOwner: constant(true),
		secretExpiry: constant("2099-01-01T00:00:00Z"),
		checkConnection: async () => null,
		listRemoteBoxes: async () => [],
		revokeSecrets: async () => {
			revoked++;
		},
		disconnect: unexpected,
	};
	const props = { held: { can: { manage } }, readOnly: false } as unknown as Parameters<typeof AccountSettings>[0];
	page.render(<AccountSettings {...props} />);
	const toggle = await page.screen.findByRole("switch", { name: "Manage keys", checked: true });
	assert.match(toggle.getAttribute("aria-description") ?? "", /Existing keys and Box access stay unchanged/);
	await page.user.hover(page.screen.getByRole("button", { name: "About secret management" }));
	assert.ok(await page.screen.findByText(/Turn on to let this Pi/));
	await page.user.click(toggle);
	await waitFor(() => assert.equal(revoked, 1));
	assert.ok(page.screen.getByText("Connected"));
});

it("explains gateway trust before clearing a manually saved key", async () => {
	let cleared = false;
	const manage = {
		configured: constant(true),
		managedFingerprint: constant(""),
		gatewayFingerprint: constant("SHA256:example"),
		listRemoteBoxes: async () => [],
		checkConnection: async () => null,
		clearGatewayTrust: async () => {
			cleared = true;
		},
	};
	const props = { held: { can: { manage } }, readOnly: false } as unknown as Parameters<typeof AccountSettings>[0];
	page.render(<AccountSettings {...props} />);
	await page.user.click(await page.screen.findByRole("button", { name: "Clear saved gateway key" }));
	assert.ok(await page.screen.findByText(/Only do this if your administrator/));
	assert.equal(cleared, false);
	await page.user.click(page.screen.getByRole("button", { name: "Forget key" }));
	await waitFor(() => assert.ok(cleared));
});

it("keeps key drafts scoped to their project across creation and cancellation", async () => {
	const first = { ...agent, name: "pi-demo", plainVariables: 0, boxCount: 1 };
	const second = { ...first, name: "pi-work", boxCount: 2 };
	const changes: unknown[] = [];
	const manage = {
		listEnvironments: async () => [first, second, { ...first, name: "pi-mixed", directSecrets: 1 }],
		sources: async () => [],
		publish: async (args: unknown) => {
			changes.push(args);
			return second;
		},
	} as unknown as Parameters<typeof Projects>[0]["manage"];
	page.render(<Projects manage={manage} org="studio" endpoint="https://controller.example.com" />);
	const demo = within(await page.screen.findByRole("region", { name: "pi-demo" }));
	const work = within(page.screen.getByRole("region", { name: "pi-work" }));
	assert.equal(page.screen.queryByText("pi-mixed"), null);
	assert.equal(demo.getByRole("heading").textContent, "pi-demo");
	await page.user.click(work.getByRole("button", { name: "Edit TOKEN" }));
	const editDialog = within(page.screen.getByRole("dialog", { name: "Edit" }));
	await page.user.type(editDialog.getByLabelText("Secret value (required to save edits)"), "discard");
	assert.equal(demo.queryByLabelText(/Secret value/), null);
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(!page.screen.queryByRole("dialog")));
	await page.user.click(page.screen.getByRole("button", { name: "New project" }));
	const form = within(page.screen.getByRole("dialog", { name: "New project" }));
	await page.user.type(form.getByRole("textbox", { name: "Project" }), "demo");
	assert.ok(form.getByText(/already exists/));
	assert.equal((form.getByRole("button", { name: "Create project" }) as HTMLButtonElement).disabled, true);
	await page.user.click(form.getByRole("button", { name: "Cancel" }));
	await page.user.click(work.getByRole("button", { name: "Edit TOKEN" }));
	const editor = within(page.screen.getByRole("dialog", { name: "Edit" }));
	assert.equal(editor.queryByDisplayValue("discard"), null);
	await page.user.type(editor.getByLabelText("Secret value (required to save edits)"), "work-only");
	await page.user.click(editor.getByRole("checkbox", { name: /Apply the selected changes/ }));
	await page.user.click(editor.getByRole("button", { name: "Save selected keys (1)" }));
	await waitFor(() => assert.equal(changes.length, 1));
	assert.partialDeepStrictEqual(changes[0], {
		project: "pi-work",
		create: false,
		changes: [{ rule: { name: "TOKEN" }, input: { value: "work-only" } }],
	});
	assert.equal(page.screen.queryByDisplayValue("work-only"), null);
});

it("brands the matching browser tab after its saved title loads and respects custom titles", async () => {
	const thing = ids.thing("preview", CubiclePreview);
	const view = createRef<HTMLDivElement>();
	page.render(
		<div data-pane-layout="">
			<div data-pane-tab="thing:other">
				<button type="button" role="tab">
					Other
				</button>
			</div>
			<div data-pane-tab={`thing:${thing}`}>
				<button type="button" role="tab">
					<span data-pane-title="">Loading</span>
				</button>
			</div>
			<div ref={view}>
				<PreviewTab view={view} thing={thing} port={8000} pageTitle="Moonlit" />
			</div>
		</div>,
	);
	const tab = (await page.screen.findAllByRole("tab"))[1];
	assert.ok(tab);
	const title = tab.querySelector("[data-pane-title]");
	assert.ok(title);
	title.textContent = "Preview :8000";
	await waitFor(() => assert.equal(tab.querySelector("[data-browser-title]")?.textContent, "8000Moonlit"));
	assert.ok(within(tab).getByRole("img", { name: "Browser, Port 8000" }).querySelector("svg"));
	assert.equal(tab.querySelector("[data-cubicle-logo]"), null);
	title.textContent = "Website";
	await waitFor(() => assert.equal(tab.querySelector("[data-browser-title]")?.textContent, "8000Website"));
	assert.ok(within(tab).getByRole("img", { name: "Browser, Port 8000" }).querySelector("svg"));
	assert.equal(page.screen.getByRole("tab", { name: "Other" }).querySelector("svg"), null);
});

it("shows the globe and bare port in the add menu and preserves custom names", async () => {
	page.render(
		<Menu.Root open>
			<Menu.Trigger>Views</Menu.Trigger>
			<Menu.Portal>
				<Menu.Positioner>
					<Menu.Popup>
						{["Browser :3000", "Preview :8000", "Dashboard"].map((name) => (
							<Menu.Item key={name} data-coding-add-thing={name} title={name} icon={<PreviewIcon />}>
								{name}
							</Menu.Item>
						))}
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>,
	);
	for (const [name, port] of [
		["Browser :3000", "3000"],
		["Preview :8000", "8000"],
	] as const) {
		const row = await page.screen.findByTitle(name);
		assert.ok(row.querySelector("svg"));
		const number = await within(row).findByText(port);
		assert.equal(number.previousElementSibling?.textContent, name);
	}
	assert.equal(page.screen.getByTitle("Dashboard").textContent, "Dashboard");
});

it("keeps the transcript preview clickable with just the globe and port", async () => {
	let opened = false;
	page.render(
		<FileCard.Root data-things-shown="preview">
			<FileCard.Icon>
				<PreviewIcon />
			</FileCard.Icon>
			<FileCard.Title
				render={
					<button
						type="button"
						onClick={() => {
							opened = true;
						}}
					/>
				}
			>
				Preview :8000
			</FileCard.Title>
			<FileCard.Description>Shown</FileCard.Description>
		</FileCard.Root>,
	);
	const title = await page.screen.findByRole("button", { name: "8000" });
	assert.ok(title.closest("[data-things-shown]")?.querySelector("svg"));
	await page.user.click(title);
	assert.ok(opened);
	title.textContent = "Browser :3000";
	await waitFor(() => assert.equal(title.textContent, "3000"));
	title.textContent = "Dashboard";
	await waitFor(() => assert.equal(title.textContent, "Dashboard"));
});

it("zooms the preview in both directions, resets and closes with Escape", async () => {
	function Zoom() {
		const [percent, setPercent] = useState(100);
		return <PreviewZoom percent={percent} onChange={setPercent} />;
	}
	page.render(<Zoom />);
	const click = async (name: string) => page.user.click(await page.screen.findByRole("button", { name }));
	await click("Zoom preview");
	await click("Zoom out");
	await page.screen.findByText("90%");
	await click("Zoom in");
	await click("Zoom in");
	await click("110%");
	await page.screen.findByText("100%");
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(!page.screen.queryByRole("dialog")));
});

it("navigates preview paths locally and discards forward history after a new visit", async () => {
	function History() {
		const [path, setPath] = useState("/");
		return (
			<>
				<PreviewHistory path={path} disabled={false} onVisit={setPath} />
				<output aria-label="Path">{path}</output>
				<button type="button" onClick={() => setPath("/pricing/")}>
					Pricing
				</button>
				<button type="button" onClick={() => setPath("/docs/")}>
					Docs
				</button>
			</>
		);
	}
	page.render(<History />);
	await page.screen.findByRole("button", { name: "Back" });
	const button = (name: string) => page.screen.getByRole<HTMLButtonElement>("button", { name });
	assert.ok(button("Back").disabled && button("Forward").disabled);
	await page.user.click(button("Pricing"));
	await page.user.click(button("Back"));
	assert.equal(page.screen.getByRole("status", { name: "Path" }).textContent, "/");
	await page.user.click(button("Forward"));
	assert.equal(page.screen.getByRole("status", { name: "Path" }).textContent, "/pricing/");
	await page.user.click(button("Back"));
	await page.user.click(button("Docs"));
	assert.ok(button("Forward").disabled);
	await page.user.click(button("Back"));
	assert.equal(page.screen.getByRole("status", { name: "Path" }).textContent, "/");
});

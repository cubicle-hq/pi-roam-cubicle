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
import { messages } from "../src/messages.ts";
import { AccountSettings } from "../src/web/account-settings.tsx";
import { CopyField, Resources } from "../src/web/box-components.tsx";
import { BoxMake } from "../src/web/box-make.tsx";
import { AwakeHolders, BoxSettings } from "../src/web/box-settings.tsx";
import { PreviewIcon } from "../src/web/preview-icon.tsx";
import { PreviewTab } from "../src/web/preview-tab.tsx";
import { PreviewHistory, PreviewScreen, PreviewShare, PreviewZoom } from "../src/web/preview-view.tsx";
import { Projects } from "../src/web/projects.tsx";
import { BoxServices } from "../src/web/services.tsx";
import { BoxSnapshots } from "../src/web/snapshots.tsx";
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

const defaultSize = { id: "default", vcpus: 4, memoryMiB: 8192, diskGiB: 40, allowed: true } as const;

/** What Cubicle lists for a pay-as-you-go org: no prices, and large outside its plan. */
const paygBoxOptions = {
	sizes: [
		{ id: "small", vcpus: 2, memoryMiB: 4096, diskGiB: 40, allowed: true },
		defaultSize,
		{ id: "large", vcpus: 8, memoryMiB: 16384, diskGiB: 80, allowed: false },
	],
	images: [{ id: "debian-desktop", name: "Debian desktop", available: true }],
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
					madeChanges: () => constant(0),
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
					deletedChatBoxes: unexpected,
					boxOptions: unexpected,
					deleteChatBox: unexpected,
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
			<Resources size="default" state="running" info={defaultSize} />
			<CopyField label="Box ID" value={id} />
		</>,
	);
	assert.equal((await page.screen.findByText("Running")).querySelectorAll("rect").length, 13);
	assert.equal(page.screen.getByText("4 vCPU").previousElementSibling?.childElementCount, 4);
	assert.equal(page.screen.getByText("8 GiB").previousElementSibling?.childElementCount, 8);
	assert.equal(page.screen.getByText(id).tagName, "CODE");
	assert.equal(page.screen.queryByText("default"), null);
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
		await waitFor(() => assert.equal(page.screen.queryAllByText("Account default").length, 0));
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
			deletedChatBoxes: async () => [],
			boxOptions: async () => paygBoxOptions,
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

		const sizePicker = page.screen.getByRole<HTMLSelectElement>("combobox", { name: "Size" });
		await waitFor(() =>
			assert.deepEqual(
				[...sizePicker.options].map((option) => option.text),
				[
					"Small · 2 vCPU, 4 GiB, 40 GiB disk",
					"Medium · 4 vCPU, 8 GiB, 40 GiB disk",
					"Large · 8 vCPU, 16 GiB, 80 GiB disk · not on your plan",
				],
			),
		);
		assert.equal(sizePicker.value, "default");
		assert.equal(
			(document.querySelector("[data-cubicle-default-image]") as HTMLSelectElement).value,
			"debian-desktop",
		);
		assert.ok(page.screen.getByText("40 GiB disk"));
		assert.equal(page.screen.queryByText(/\$|\/min/), null);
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
		assert.ok(page.screen.getByText("2 vCPU"));
		assert.ok(page.screen.getByText("4 GiB"));
		await page.user.click(await page.screen.findByRole("button", { name: "Save defaults" }));
		await waitFor(() => assert.deepEqual(changes, [{ defaultSize: "small", defaultBaseImage: "" }]));
		await page.user.click(page.screen.getByRole("button", { name: "Save connection" }));
		await waitFor(() => assert.deepEqual(changes[1], { apiKey: "draft", org: "studio", sshIdentityFile: "" }));
		await page.user.click(disconnect);
		await waitFor(() => assert.ok(disconnected));
	});

	it("shows a short approval code and polls while pending, asking for Environments", async () => {
		let polls = 0;
		const manage = {
			controllerUrl: constant("https://controller.example.com"),
			configured: constant(false),
			beginConnect: async (args: { allowEnvironments: boolean }) => {
				assert.deepEqual(args, { allowEnvironments: true });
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

	it("given a grant without deletion, shows Connected with a Reconnect banner that starts a new approval", async () => {
		const missing = "boxes:delete";
		const reconnectProblem = { message: messages.message("reconnectForPermissions", missing), details: missing };
		const approvalCode = "WXYZ-9876";
		const pollLongerThanTheTest = 60_000;

		const manage = {
			controllerUrl: constant("https://controller.example.com"),
			configured: constant(true),
			managedFingerprint: constant("verified"),
			problem: constant(reconnectProblem),
			checkConnection: async () => null,
			listRemoteBoxes: async () => [],
			deletedChatBoxes: async () => [],
			listEnvironments: async () => [],
			sources: async () => [],
			beginConnect: async () => ({
				userCode: approvalCode,
				url: "https://example.test/approve",
				interval: pollLongerThanTheTest,
			}),
		};

		// SAFETY: AccountSettings reads only the members this stand-in gives.
		const props = { held: { can: { manage } }, readOnly: false } as unknown as Parameters<typeof AccountSettings>[0];
		page.render(<AccountSettings {...props} />);

		const banner = "Reconnect to allow deleting Boxes. This connection lacks boxes:delete.";
		assert.ok(await page.screen.findByText(banner));
		assert.ok(page.screen.getByText("Connected"));
		await page.user.click(page.screen.getByRole("button", { name: "Reconnect" }));
		assert.ok(await page.screen.findByText(approvalCode));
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
		deletedChatBoxes: async () => [],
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
		deletedChatBoxes: async () => [],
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
		deletedChatBoxes: async () => [],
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
		deletedChatBoxes: async () => [],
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
		deletedChatBoxes: async () => [],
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

it("given a small Box, choosing Medium and Change size resizes it to default and says it reboots", async () => {
	const resizes: { size: string }[] = [];

	const edit = {
		boxId: constant("small-box-id"),
		size: constant("small"),
		boxState: constant("running"),
		resize: async (args: { size: string }) => resizes.push(args),
		deletion: async () => null,
		awakeHolders: async () => [],
		services: async () => null,
	};

	const props = { held: { can: { edit } }, readOnly: false, workspace: pi, thing: ids.thing("box") };
	// SAFETY: BoxSettings reads only the edit members given here.
	page.render(<BoxSettings {...(props as unknown as Parameters<typeof BoxSettings>[0])} />);

	assert.ok(await page.screen.findByText(/restarts at the new size and loses what was in memory/));
	await page.user.selectOptions(page.screen.getByDisplayValue("Small"), "Medium");
	await page.user.click(page.screen.getByRole("button", { name: "Change size" }));

	await waitFor(() => assert.deepEqual(resizes, [{ size: "default" }]));
});

it("given a running Box, Restart, Stop and Try it reach the Box, and Try it shows the exit code and log", async () => {
	const calls: unknown[] = [];
	const unameLine = "Linux chat-box 6.1.0 x86_64 GNU/Linux";

	const edit = {
		boxId: constant("chat-box-id"),
		boxState: constant("running"),
		deletion: async () => null,
		awakeHolders: async () => [],
		services: async () => null,
		restart: async () => calls.push("restart"),
		pause: async (args: { includeMemory: boolean }) => calls.push(args),
		tryIt: async (args: { command: string }) => calls.push(args) && { exitCode: 0, log: unameLine },
	};

	const props = { held: { can: { edit } }, readOnly: false, workspace: pi, thing: ids.thing("box") };
	// SAFETY: BoxSettings reads only the edit members given here.
	page.render(<BoxSettings {...(props as unknown as Parameters<typeof BoxSettings>[0])} />);

	const click = async ({ button, callsAfter }: { button: string; callsAfter: number }) => {
		await page.user.click(await page.screen.findByRole("button", { name: button }));
		await waitFor(() => assert.equal(calls.length, callsAfter));
	};

	await click({ button: "Restart", callsAfter: 1 });
	await click({ button: "Stop", callsAfter: 2 });
	await page.user.type(page.screen.getByPlaceholderText("uname -a"), "uname -a");
	await click({ button: "Run", callsAfter: 3 });

	assert.ok(await page.screen.findByText(`Exited with 0\n${unameLine}`, { normalizer: (text) => text }));
	assert.deepEqual(calls, ["restart", { includeMemory: false }, { command: "uname -a" }]);
});

it("given a Box named chat-box, Delete asks for its name and deletes it only once the name is typed in full", async () => {
	const deletes: unknown[] = [];

	const edit = {
		boxId: constant("chat-box-id"),
		boxName: constant("chat-box"),
		boxState: constant("running"),
		deletion: async () => null,
		awakeHolders: async () => [],
		services: async () => null,
	};

	const deleting = { deleteRemote: async <T,>(args: T) => deletes.push(args) };
	const props = { held: { can: { edit, deleting } }, readOnly: false, workspace: pi, thing: ids.thing("box") };
	// SAFETY: BoxSettings reads only the edit and deleting members given here.
	page.render(<BoxSettings {...(props as unknown as Parameters<typeof BoxSettings>[0])} />);

	await page.user.click(await page.screen.findByRole("button", { name: "Delete…" }));
	const nameField = page.screen.getByLabelText(/^Type chat-box to delete this Box at Cubicle/);
	const deleteBox = page.screen.getByRole<HTMLButtonElement>("button", { name: "Delete Box" });
	const [nameWithoutItsLastLetter, lastLetter] = ["chat-bo", "x"];
	await page.user.type(nameField, nameWithoutItsLastLetter);
	const disabledWithPartOfTheName = deleteBox.disabled;
	await page.user.type(nameField, lastLetter);
	await page.user.click(deleteBox);

	await waitFor(() => assert.deepEqual(deletes, [{}]));
	assert.equal(disabledWithPartOfTheName, true);
});

it("given a Box made from the project snapshot, Reset says the ID and links change and resets only once confirmed", async () => {
	const resets: unknown[] = [];
	const unusedUntil27December = { keep: false, deleteAfter: "2026-12-27T10:00:00.000Z" };

	const edit = {
		boxId: constant("chat-box-id"),
		boxState: constant("running"),
		deletion: async () => unusedUntil27December,
		awakeHolders: async () => [],
		services: async () => null,
	};

	const restoring = { snapshots: async () => ({ holders: [] }), reset: async <T,>(args: T) => resets.push(args) };
	const props = { held: { can: { edit, restoring } }, readOnly: false, workspace: pi, thing: ids.thing("box") };
	// SAFETY: BoxSettings reads only the edit and restoring members given here.
	page.render(<BoxSettings {...(props as unknown as Parameters<typeof BoxSettings>[0])} />);

	await page.user.click(await page.screen.findByRole("button", { name: "Reset…" }));
	const resetsBeforeConfirming = resets.length;
	assert.ok(page.screen.getByText(/The new Box has a new ID, preview links and SSH address/));
	await page.user.click(page.screen.getByRole("button", { name: "Reset Box" }));

	await waitFor(() => assert.deepEqual(resets, [{}]));
	assert.equal(resetsBeforeConfirming, 0);
});

it("given a Box unused until 27 December, its page says when it's deleted, and Keep this Box keeps it", async () => {
	const keeps: { keep: boolean }[] = [];
	const unusedUntil27December = { keep: false, deleteAfter: "2026-12-27T10:00:00.000Z" };
	const kept = { keep: true, deleteAfter: "" };

	const edit = {
		boxId: constant("chat-box-id"),
		boxState: constant("paused"),
		deletion: async () => (keeps.length ? kept : unusedUntil27December),
		awakeHolders: async () => [],
		keep: async (args: { keep: boolean }) => keeps.push(args),
		services: async () => null,
	};

	const props = { held: { can: { edit } }, readOnly: false, workspace: pi, thing: ids.thing("box") };
	// SAFETY: BoxSettings reads only the edit members given here.
	page.render(<BoxSettings {...(props as unknown as Parameters<typeof BoxSettings>[0])} />);

	const deletedOn = new Date(unusedUntil27December.deleteAfter).toLocaleDateString();
	assert.ok(await page.screen.findByText(`Unused until ${deletedOn}, this Box is deleted`, { exact: false }));
	await page.user.click(page.screen.getByRole("button", { name: "Keep this Box" }));

	assert.ok(await page.screen.findByText("Kept: this Box isn't deleted for being unused."));
	assert.deepEqual(keeps, [{ keep: true }]);
	assert.ok(page.screen.getByRole("button", { name: "Stop keeping" }));
});

it("given a Box held awake by test.standin and a chat's tool call, the Box page's holders name both with their end times", async () => {
	const standInUntil = "2026-12-25T10:30:00.000Z";
	const toolCallUntil = "2026-12-25T10:03:00.000Z";

	const holders = [
		{ holder: "test.standin", until: standInUntil },
		{ holder: "", until: toolCallUntil },
	];

	page.render(<AwakeHolders holders={holders} />);

	const timeOf = (iso: string) => new Date(iso).toLocaleTimeString();
	assert.ok(await page.screen.findByText(`Kept awake by test.standin until ${timeOf(standInUntil)}`));
	assert.ok(page.screen.getByText(`Kept awake by a chat's tool call until ${timeOf(toolCallUntil)}`));
});

it("given web restarting 6 times in 10 minutes and api running, the Box page lists both, with Logs and Restart for web", async () => {
	const restarts: { name: string }[] = [];
	const webLog = "2026-12-25T10:00:00+0000 box web.sh[401]: Error: port 3000 is in use";

	const edit = {
		services: async () => [
			{ name: "web", state: "activating", restarts: 7, recentRestarts: 6, healthy: false },
			{ name: "api", state: "active", restarts: 0, recentRestarts: 0, healthy: true },
		],
		restartService: async (args: { name: string }) => {
			restarts.push(args);

			return null;
		},
		serviceLogs: async () => webLog,
	};

	page.render(<BoxServices edit={edit} boxState="running" readOnly={false} />);

	const table = await page.screen.findByRole("table", { name: "Services" });
	const [, webRow, apiRow] = within(table).getAllByRole("row");
	assert.ok(webRow && apiRow);
	const firstThreeCells = (row: HTMLElement) => [...row.children].slice(0, 3).map((cell) => cell.textContent);
	assert.deepEqual(
		{ web: firstThreeCells(webRow), api: firstThreeCells(apiRow) },
		{ web: ["web", "Unhealthy: 6 restarts in 10 minutes", "7"], api: ["api", "active", "0"] },
	);
	await page.user.click(within(webRow).getByRole("button", { name: "Logs" }));
	assert.ok(await page.screen.findByText(webLog));
	await page.user.click(within(webRow).getByRole("button", { name: "Restart" }));
	await waitFor(() => assert.deepEqual(restarts, [{ name: "web" }]));
});

it("given a snapshot of this Box and one of another Box, the list counts 2 of 3 slots and restores only this Box's", async () => {
	const restores: { snapshot: string }[] = [];
	const thisBoxId = "chat-box-id";
	const beforeChange = { id: "snapshot-before-change", name: "before-change", box: "chat-box", boxId: thisBoxId };
	const workbenchBackup = { id: "snapshot-of-workbench", name: "backup", box: "workbench", boxId: "workbench-id" };
	const twoOfThree = { max: 3, holders: [beforeChange, workbenchBackup].map((each) => ({ ...each, project: false })) };

	const restoring = {
		snapshots: async () => twoOfThree,
		restore: async (args: { snapshot: string }) => {
			restores.push(args);

			return null;
		},
		newBoxFrom: async () => null,
		deleteSnapshot: async () => null,
	};

	page.render(<BoxSnapshots restoring={restoring} boxId={thisBoxId} readOnly={false} />);

	assert.ok(await page.screen.findByText("2 of 3 used across the organization"));
	assert.ok(page.screen.getByText("Taken from workbench"));
	// getByRole throws unless exactly one Restore shows, so the workbench's snapshot has none.
	await page.user.click(page.screen.getByRole("button", { name: "Restore" }));

	await waitFor(() => assert.deepEqual(restores, [{ snapshot: beforeChange.id }]));
});

it("given this Box's snapshot before-change, New Box from this asks for a Box from it and says one was made", async () => {
	const copies: { snapshot: string }[] = [];
	const beforeChange = { id: "snapshot-before-change", name: "before-change", box: "chat-box", boxId: "chat-box-id" };

	const restoring = {
		snapshots: async () => ({ holders: [{ ...beforeChange, project: false }] }),
		newBoxFrom: async (args: { snapshot: string }) => {
			copies.push(args);

			return null;
		},
		restore: async () => null,
		deleteSnapshot: async () => null,
	};

	page.render(<BoxSnapshots restoring={restoring} boxId={beforeChange.boxId} readOnly={false} />);

	await page.user.click(await page.screen.findByRole("button", { name: "New Box from this" }));

	assert.ok(await page.screen.findByText("Made a Box from before-change, beside this one."));
	assert.deepEqual(copies, [{ snapshot: beforeChange.id }]);
});

it("given a Box of a chat deleted on 21 December, Global → Cubicle lists it with its dates, and Delete now deletes it", async () => {
	const chatBox = {
		id: "chat-box-id",
		name: "chat-box",
		chatDeletedAt: "2026-12-21T09:00:00.000Z",
		deleteAfter: "2026-12-27T10:00:00.000Z",
	};

	const deletes: { id: string }[] = [];

	const manage = {
		configured: constant(true),
		org: constant("studio"),
		checkConnection: async () => null,
		listRemoteBoxes: async () => [],
		deletedChatBoxes: async () => (deletes.length ? [] : [chatBox]),
		deleteChatBox: async (args: { id: string }) => deletes.push(args),
	};

	// SAFETY: AccountSettings reads only the manage members given here.
	const props = { held: { can: { manage } }, readOnly: false } as unknown as Parameters<typeof AccountSettings>[0];
	page.render(<AccountSettings {...props} />);

	const list = await page.screen.findByRole("table", { name: "Boxes of deleted chats" });
	const day = (iso: string) => new Date(iso).toLocaleDateString();
	assert.deepEqual(
		[...list.querySelectorAll("tbody th, tbody td")].map((cell) => cell.textContent),
		["chat-box", day(chatBox.chatDeletedAt), day(chatBox.deleteAfter), "Delete now"],
	);
	await page.user.click(within(list).getByRole("button", { name: "Delete now" }));

	await waitFor(() => assert.equal(page.screen.queryByRole("table", { name: "Boxes of deleted chats" }), null));
	assert.deepEqual(deletes, [{ id: chatBox.id }]);
});

it("given Global → Cubicle open when a chat is deleted, both Box tables list again without a reload", async () => {
	const chatBox = { id: "chat-box-id", name: "chat-box", org: "studio", size: "small", state: "running" };
	const deletedChat = { id: chatBox.id, name: chatBox.name, chatDeletedAt: "", deleteAfter: "" };
	const deletedChats: (typeof deletedChat)[] = [];
	const atCubicle = { boxes: [chatBox], deletedChats };

	const manage = {
		configured: constant(true),
		org: constant("studio"),
		madeChanges: constant<number>(0),
		checkConnection: async () => null,
		listRemoteBoxes: async () => atCubicle.boxes,
		deletedChatBoxes: async () => atCubicle.deletedChats,
	};

	// SAFETY: AccountSettings reads only the manage members given here.
	const props = { held: { can: { manage } }, readOnly: false } as unknown as Parameters<typeof AccountSettings>[0];
	let markMadeChanged = () => {};

	/** The page, whose account's madeChanges moves when the test marks the made Boxes changed; `manage` stays the same object. */
	function GlobalCubicle() {
		const [madeChanges, setMadeChanges] = useState(0);
		markMadeChanged = () => setMadeChanges((count) => count + 1);
		manage.madeChanges = constant(madeChanges);

		return <AccountSettings {...props} />;
	}

	page.render(<GlobalCubicle />);
	const piRoamBoxes = async () => within(await page.screen.findByRole("table", { name: "Pi Roam Boxes" }));
	assert.ok(await (await piRoamBoxes()).findByText("Running"));

	// The chat's deletion pauses its Box and lists it among the Boxes of deleted chats.
	atCubicle.boxes = [{ ...chatBox, state: "paused" }];
	atCubicle.deletedChats = [deletedChat];
	markMadeChanged();

	assert.ok(await page.screen.findByRole("table", { name: "Boxes of deleted chats" }));
	assert.ok(await (await piRoamBoxes()).findByText("Paused"));
});

it("given a person's token link for port 3000, the preview pane loads it and opens it in a new tab", async () => {
	const tokenLink = "https://p3000.preview.cubicle.sh/_cubicle/auth#tok-3000";
	const data = { box: ids.thing("box"), port: 3000, path: "/", problem: null };
	const can = { read: { refresh: unexpected, pageTitle: async () => "" }, look: { browserLink: constant(tokenLink) } };
	const props = { workspace: pi, thing: ids.thing("preview", CubiclePreview), held: { data, can } };
	// SAFETY: PreviewScreen reads only the data, read and look members given here.
	page.render(<PreviewScreen {...(props as unknown as Parameters<typeof PreviewScreen>[0])} />);

	const newTab = await page.screen.findByRole("link", { name: "Open in new tab" });
	const frame = page.screen.getByTitle("Cubicle Preview :3000");
	assert.deepEqual(
		{ newTab: newTab.getAttribute("href"), frameToken: new URL(frame.getAttribute("src") ?? "").hash },
		{ newTab: tokenLink, frameToken: "#tok-3000" },
	);
});

it("given a preview not shared, Share publicly for 7 days asks the server to share it for 168 hours", async () => {
	const shares: { hours: number }[] = [];

	const sharing = {
		share: async ({ hours }: { hours: number }) => void shares.push({ hours }),
		stopSharing: unexpected,
	};

	// SAFETY: PreviewShare calls only share and stopSharing.
	page.render(<PreviewShare link="" sharedUntil="" sharing={sharing as never} />);

	await page.user.click(await page.screen.findByRole("button", { name: "Share publicly" }));
	await page.user.selectOptions(await page.screen.findByRole("combobox", { name: "Share for" }), "7 days");
	await page.user.click(
		within(await page.screen.findByRole("dialog")).getByRole("button", { name: "Share publicly" }),
	);

	const sevenDaysInHours = 168;
	await waitFor(() => assert.deepEqual(shares, [{ hours: sevenDaysInHours }]));
});

it("given a preview shared until 1 January, the popup shows its public link and Stop sharing ends it", async () => {
	const publicLink = "https://p3000.preview.cubicle.sh/_cubicle/auth#tok-3000";
	const sharedUntilNewYear = "2027-01-01T12:00:00.000Z";
	let stops = 0;

	const sharing = {
		share: unexpected,
		stopSharing: async () => {
			stops++;
		},
	};

	// SAFETY: PreviewShare calls only share and stopSharing.
	page.render(<PreviewShare link={publicLink} sharedUntil={sharedUntilNewYear} sharing={sharing as never} />);

	await page.user.click(await page.screen.findByRole("button", { name: "Share publicly" }));
	const popup = within(await page.screen.findByRole("dialog"));
	await page.user.click(popup.getByRole("button", { name: "Stop sharing" }));

	await waitFor(() => assert.equal(stops, 1));
	assert.ok(popup.getByText(publicLink));
});

it("given an editor's pane on a preview shared until 1 January, Share publicly shows the token link to copy", async () => {
	const tokenLink = "https://p3000.preview.cubicle.sh/_cubicle/auth#tok-3000";
	const sharedUntilNewYear = "2027-01-01T12:00:00.000Z";
	const webPort = 3000;
	const look = { browserLink: constant(tokenLink), sharedUntil: constant(sharedUntilNewYear) };
	const data = { box: ids.thing("box"), port: webPort, path: "/", problem: null };
	const can = { read: { refresh: unexpected, pageTitle: async () => "" }, look, sharing: {} };
	const props = { workspace: pi, thing: ids.thing("preview", CubiclePreview), held: { data, can } };
	// SAFETY: PreviewScreen reads only the data, read, look and sharing members given here.
	page.render(<PreviewScreen {...(props as unknown as Parameters<typeof PreviewScreen>[0])} />);

	await page.user.click(await page.screen.findByRole("button", { name: "Share publicly" }));

	assert.ok(within(await page.screen.findByRole("dialog")).getByText(tokenLink));
});

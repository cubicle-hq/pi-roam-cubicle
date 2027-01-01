import { Button, Modal, Stack } from "@earendil-works/elanor-react";
import { type FacetSelf, mayMake, PI_WORKSPACE, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { rankLabel } from "@earendil-works/pi-roam/v1/mentions";
import { componentOf, pageHold, useMessages, useMessageText, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { CommandGroup, CommandItem, useCommandMenuQuery } from "@earendil-works/pi-roam/v1/web/commands";
import { LocationPage, type LocationPageProps } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	Children,
	type ComponentProps,
	cloneElement,
	isValidElement,
	useContext,
	useEffect,
	useId,
	useState,
} from "react";
import { CubicleBox } from "../contract.ts";
import { messages } from "../messages.ts";
import { CreateBoxDialog } from "./box-make.tsx";
import { CubicleLogo } from "./cubicle-logo.tsx";
import styles from "./device-picker.module.css";
import { type Target, Thread, ThreadChoices, useBoxHome, useThreadTitle } from "./thread-location.tsx";

const MAKES = ["info", "makes"] as const;

type Draft = { choose: ((target: Target) => void) | undefined; workspace: WorkspaceId; initialName: string };

export function suggestedBoxName(title: string) {
	return title
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-/, "")
		.slice(0, 63)
		.replace(/-$/, "");
}

function CreateDevice({ open }: { open: (draft: Draft) => void }) {
	const choose = useContext(Thread)?.choose;
	const threadTitle = useThreadTitle();
	const { t } = useMessages(messages);
	const query = useCommandMenuQuery();
	const root = useWorkspace(PI_WORKSPACE, MAKES);
	if (root.kind !== "ready" || !mayMake(root.held.data.makes, CubicleBox)) return null;
	const title = t("createDevice");
	if (!rankLabel(query, title) && !rankLabel(query, t("createDeviceSearch"))) return null;
	return (
		<>
			{!query.trim() && <div aria-hidden="true" className={styles.divider} />}
			<CommandItem
				icon={CubicleLogo}
				title={title}
				onPick={() =>
					open({ choose, workspace: root.held.data.info.workspace, initialName: suggestedBoxName(threadTitle) })
				}
			/>
		</>
	);
}

type Selection = { page: LocationPageProps; target: Target };

function ConnectDraft({ selection: { page, target }, close }: { selection: Selection; close: () => void }) {
	const { t } = useMessages(messages);
	const [error, setError] = useState<string>();
	useBoxHome(
		page.workspace,
		error ? undefined : target,
		(location) => {
			close();
			page.onChange({ kind: "folder", location });
		},
		setError,
	);
	return (
		<Modal.Root
			open
			onOpenChange={(open) => {
				if (!open) close();
			}}
		>
			<Modal.Portal>
				<Modal.Backdrop />
				<Modal.Viewport>
					<Modal.Popup>
						<Modal.Title>{error ? t("boxHomeUnavailable") : t("connectingBox", target.name)}</Modal.Title>
						{error && <Modal.Body>{error}</Modal.Body>}
						<Modal.Actions>
							<Button hierarchy="tertiary" onClick={close}>
								{t("cancel")}
							</Button>
						</Modal.Actions>
					</Modal.Popup>
				</Modal.Viewport>
			</Modal.Portal>
		</Modal.Root>
	);
}

// The start screen's “Choose a folder…” returns a LocationPage. Carry its own
// callback into the machine list, leaving project picks and other pages intact.
function draftChoices(children: React.ReactNode, connect: (selection: Selection) => void) {
	return Children.map(children, (child) => {
		if (
			!isValidElement<ComponentProps<typeof CommandItem>>(child) ||
			typeof child.type !== "function" ||
			child.type.name !== CommandItem.name ||
			!child.props.onPick
		)
			return child;
		const pick = child.props.onPick;
		return cloneElement(child, {
			onPick: () => {
				const result = pick();
				if (
					!result ||
					!("page" in result) ||
					!isValidElement<LocationPageProps>(result.page) ||
					typeof result.page.type !== "function" ||
					result.page.type.name !== LocationPage.name
				)
					return result;
				const page = result.page.props;
				const current = page.value?.kind === "folder" ? page.value.location.machine : undefined;
				return {
					page: (
						<Thread.Provider
							value={{ workspace: page.workspace, current, choose: (target) => connect({ page, target }) }}
						>
							{result.page}
						</Thread.Provider>
					),
				};
			},
		});
	});
}

export function registerDevicePicker(self: FacetSelf) {
	// Pi dismisses the picker before running onPick. Keep the sheet alive in this page's hold.
	let connect: ((selection: Selection) => void) | undefined;
	let open: ((draft: Draft) => void) | undefined;
	pageHold(self, function DeviceSheet() {
		const [selection, setSelection] = useState<Selection>();
		const [draft, setDraft] = useState<Draft>();
		useEffect(() => {
			open = setDraft;
			connect = setSelection;
			return () => {
				open = undefined;
				connect = undefined;
			};
		}, []);
		if (selection) return <ConnectDraft selection={selection} close={() => setSelection(undefined)} />;
		const close = () => setDraft(undefined);
		return draft ? <CreateBoxDialog {...draft} close={close} /> : null;
	});

	// Pi exposes the group token but no machine-specific slot. Keep its listbox structure
	// and identify the location picker by message identity across locales.
	function Group({ title, children }: ComponentProps<typeof CommandGroup>) {
		const text = useMessageText();
		const id = useId();
		const machines =
			title.namespace === "pi.sessions" && (title.key === "machineHeading" || title.key === "otherMachines");
		return (
			<Stack role="group" aria-labelledby={id} data-command-group="" gap="small" align="stretch">
				<div className={styles.heading} id={id}>
					{text(title)}
				</div>
				{machines || (title.namespace === "pi.sessions" && title.key === "folderOnMachine") ? (
					<ThreadChoices machines={machines}>{children}</ThreadChoices>
				) : title.namespace === "pi.coding" && title.key === "whereTitle" ? (
					draftChoices(children, (selection) => connect?.(selection))
				) : (
					children
				)}
				{machines && <CreateDevice open={(draft) => open?.(draft)} />}
			</Stack>
		);
	}
	return componentOf(CommandGroup, Group, { replaces: true });
}

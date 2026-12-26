import { IconButton } from "@earendil-works/elanor-react";
import type { SessionId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { Files } from "@earendil-works/pi-roam/v1/files";
import type { ConversationKey, Location } from "@earendil-works/pi-roam/v1/harness";
import {
	ComputerIcon,
	ErrorLine,
	useAction,
	useHeld,
	useMessages,
	useMessageText,
	useThings,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { CommandItem, type OpenCommandMenu } from "@earendil-works/pi-roam/v1/web/commands";
import { useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import { LocationPage, type SessionAgent, useSessionPreset } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	Children,
	type ComponentProps,
	createContext,
	isValidElement,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useState,
} from "react";
import { CubicleBox } from "../contract.ts";
import { messages } from "../messages.ts";
import { CubicleLogo } from "./cubicle-logo.tsx";

export type Target = { machine: MachineId; name: string };
type Picker = {
	workspace: WorkspaceId;
	session?: SessionId;
	choose: (target: Target) => void;
	current: MachineId | undefined;
};
export const Thread = createContext<Picker | undefined>(undefined);

export function useThreadTitle() {
	const session = useContext(Thread)?.session;
	const workspace = useWorkspace(session, ["info"]);
	return workspace.kind === "ready" ? workspace.held.data.info.name : "";
}

export function ThreadChoices({ children, machines }: { children: ReactNode; machines: boolean }) {
	const thread = useContext(Thread);
	if (!thread) return children;
	// LocationPage also serves new sessions. An existing conversation needs a real folder.
	if (!machines && !thread.session) return children;
	if (!machines)
		return Children.map(children, (child) =>
			isValidElement<ComponentProps<typeof CommandItem>>(child) &&
			typeof child.type === "function" &&
			child.type.name === CommandItem.name &&
			child.key === null &&
			!!child.props.onPick &&
			!child.props.onContinue
				? null
				: child,
		);
	return <MachineChoices {...thread}>{children}</MachineChoices>;
}

function MachineChoices({ workspace, current, choose, children }: Picker & { children: ReactNode }) {
	const { t } = useMessages(messages);
	const boxes = useThings(workspace, { kind: CubicleBox });
	const machines = useMachines(workspace);
	if (boxes.kind !== "ready" || machines.kind !== "ready") return children;
	// Pi keys the native machine choices by ID. Leave unknown, offline and current rows alone.
	return Children.map(children, (child) => {
		if (
			!isValidElement<ComponentProps<typeof CommandItem>>(child) ||
			typeof child.type !== "function" ||
			child.type.name !== CommandItem.name ||
			!child.key ||
			child.props.disabled ||
			!child.props.onContinue ||
			child.props.onPick
		)
			return child;
		const row = machines.rows.find(
			(row) =>
				row.machine === child.key &&
				row.machine !== current &&
				row.access === "use" &&
				row.status !== "unavailable",
		);
		if (!row || !boxes.rows.some((box) => box.thing === row.machine && box.available && box.letIn && !box.hidden))
			return child;
		return (
			<CommandItem
				title={child.props.title}
				icon={CubicleLogo}
				hint={t("useBoxHome")}
				onContinue={child.props.onContinue}
				onPick={() => choose(row)}
			/>
		);
	});
}

type Props = {
	session: SessionId;
	conversation: ConversationKey;
	value: Location;
	configure: NonNullable<SessionAgent["can"]["configure"]>;
	open: OpenCommandMenu;
	name?: string | undefined;
};
export function ThreadLocation({ session, conversation, value, configure, open, name }: Props) {
	const { t } = useMessages(messages);

	const action = useAction(configure);
	const [target, setTarget] = useState<Target>();
	const [error, setError] = useState<string>();
	const move = useCallback(
		(location: Location) => action.run((ctx) => configure.moveLocation({ conversation, location }, ctx)),
		[action, configure, conversation],
	);
	const preset = useSessionPreset(session, move);
	useBoxHome(
		session,
		target,
		useCallback(
			(location: Location) => {
				setTarget(undefined);
				void move(location);
			},
			[move],
		),
		useCallback((message: string) => {
			setTarget(undefined);
			setError(message);
		}, []),
	);
	const show = () => {
		setError(undefined);
		open({
			title: t("changeLocation"),
			page: (
				<Thread.Provider value={{ workspace: session, session, current: value.machine, choose: setTarget }}>
					<LocationPage
						workspace={session}
						value={{ kind: "folder", location: value }}
						preset={preset}
						onChange={(choice) => {
							if (choice.kind === "folder") void move(choice.location);
						}}
					/>
				</Thread.Provider>
			),
		});
	};
	return (
		<>
			<IconButton
				hierarchy="tertiary"
				data-sessions-location=""
				aria-label={name ? `${t("changeLocation")} · ${t("boxTitle")} · ${name}` : t("changeLocation")}
				title={name ? `${name} · ${value.folder}` : value.folder}
				disabled={!!target || action.pending}
				onClick={show}
			>
				<ComputerIcon />
			</IconButton>
			{target && <output>{t("connectingBox", target.name)}</output>}
			<ErrorLine text={error ?? action.error} />
		</>
	);
}

export function useBoxHome(
	workspace: WorkspaceId,
	target: Target | undefined,
	move: (location: Location) => void,
	fail: (message: string) => void,
) {
	const text = useMessageText();
	const { t } = useMessages(messages);
	// Holding Files connects to the machine and may wake it. Only follow the selected Box.
	const files = useHeld(Files, target ? { workspace, machine: target.machine } : undefined, ["home"]);
	useEffect(() => {
		if (!target || files.kind === "loading") return;

		if (files.kind !== "ready") {
			fail((files.kind === "failed" ? files.error : files.why) || t("boxHomeUnavailable"));
			return;
		}
		const read = files.held.data.home;
		if (read.kind === "failed") {
			fail(read.message ? text(read.message) : read.details);
			return;
		}
		move({ machine: target.machine, folder: read.home });
	}, [files, target, move, fail, text, t]);
}

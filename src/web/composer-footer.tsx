import { Button } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ErrorLine, useAction, useComponent, useHeld, useMessages, useWatch } from "@earendil-works/pi-roam/v1/web";
import { useOpenCommandMenu } from "@earendil-works/pi-roam/v1/web/commands";
import {
	LocationPage,
	type SessionAgent,
	SessionLocation,
	useConversationLocation,
	useSessionAgent,
} from "@earendil-works/pi-roam/v1/web/sessions";
import type { ComposerFooterViewProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type ComponentProps, isValidElement, type ReactNode } from "react";
import { CubicleProjectId } from "../contract.ts";
import { messages } from "../messages.ts";
import { CubicleChatBox, CubicleChats } from "../own.ts";
import { fits, messageOf } from "../shared/fits.ts";
import { BoxBadge, useBox } from "./box-badge.tsx";
import styles from "./composer-footer.module.css";
import { ThreadLocation } from "./thread-location.tsx";

type LocationProps = ComponentProps<typeof SessionLocation>;

// Keep Pi Roam's picker (including its permissions, tooltip and keyboard controls).
export function ComposerFooter(props: ComposerFooterViewProps) {
	const { BuiltIn, location } = props;
	if (
		!isValidElement<LocationProps>(location) ||
		typeof location.type !== "function" ||
		location.type.name !== SessionLocation.name ||
		location.props.look !== "icon"
	)
		return <BuiltIn {...props} />;
	return <BuiltIn {...props} location={<BoxLocation {...location.props}>{location}</BoxLocation>} />;
}

function BoxLocation({ session, conversation, children }: LocationProps & { children: ReactNode }) {
	const where = useConversationLocation(session, conversation);
	const machine = where.kind === "ready" ? where.chosen?.machine : undefined;
	const { name, edit } = useBox(session, machine);
	const boxState = useWatch(edit?.boxState);
	const agent = useSessionAgent(session, []);
	const configure = agent.kind === "ready" ? agent.held.can.configure : undefined;
	const open = useOpenCommandMenu();
	const page = useComponent(LocationPage);
	const { t } = useMessages(messages);
	const chatBox = useHeld(CubicleChatBox, { workspace: session }, ["step"]);
	const trigger =
		configure && page && open && where.kind === "ready" && where.chosen ? (
			<ThreadLocation
				session={session}
				key={where.key}
				conversation={where.key}
				configure={configure}
				open={open}
				value={where.chosen}
				name={name}
			/>
		) : (
			children
		);

	// Until the chat is on its Box, the badge shows the step it is at.
	const at = chatBox.kind === "ready" && !name ? chatBox.held.data.step : undefined;
	const step = at?.step === "making" || at?.step === "moving" || at?.step === "failed" ? at.step : undefined;
	const label = step ? t(`chatBox_${step}`) : name;

	if (!label) {
		return trigger;
	}
	return (
		<>
			<span className={styles.location}>
				{trigger}
				<span className={styles.label} data-cubicle-location={name ? "" : undefined} data-cubicle-step={step}>
					<BoxBadge name={label} title={at?.step === "failed" ? at.reason : undefined} />
				</span>
			</span>
			{at?.step === "failed" && configure && where.kind === "ready" && fits(CubicleProjectId, at.project) && (
				// A step names the CubicleProject thing its chat's ensure came from.
				<TryAgain chat={session} project={at.project} conversation={where.key} configure={configure} />
			)}
			{name && boxState === "paused" && edit && <Wake edit={edit} />}
		</>
	);
}

/** Starts the chat's paused Box: opening the chat leaves it paused (PRD D6, state 3). */
function Wake({ edit }: { edit: NonNullable<ReturnType<typeof useBox>["edit"]> }) {
	const { t } = useMessages(messages);
	const action = useAction(edit);

	return (
		<>
			<Button
				hierarchy="tertiary"
				disabled={action.pending}
				onClick={() => void action.run((ctx) => edit.start({}, ctx))}
			>
				{t("wakeBox")}
			</Button>
			<ErrorLine text={action.error} />
		</>
	);
}

type TryAgainProps = {
	chat: WorkspaceId;
	project: CubicleProjectId;
	conversation: ConversationKey;
	configure: NonNullable<SessionAgent["can"]["configure"]>;
};

/** Ensures the chat's Box again and moves the chat there, as the agent's part does before a request (TDD D3). */
function TryAgain({ chat, project, conversation, configure }: TryAgainProps) {
	const { t } = useMessages(messages);
	const chats = useHeld(CubicleChats, { workspace: chat, project }, []);
	const action = useAction(configure);

	if (chats.kind !== "ready") {
		return null;
	}

	const { ensure, moved } = chats.held.plain;

	const tryAgain = () =>
		action.run(async (ctx) => {
			const location = await ensure({}, ctx);

			try {
				await configure.moveLocation({ conversation, location }, ctx);
			} catch (error) {
				await moved({ failure: messageOf(error) }, ctx);
				throw error;
			}

			await moved({}, ctx);
		});

	return (
		<>
			<Button hierarchy="tertiary" disabled={action.pending} onClick={() => void tryAgain()}>
				{t("tryAgain")}
			</Button>
			<ErrorLine text={action.error} />
		</>
	);
}

import { Button } from "@earendil-works/elanor-react";
import { mayMake, type SessionId, type ThingId } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	type MakeState,
	PublicIcon,
	plugin,
	useAction,
	useHeldEach,
	useMessages,
	useThings,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useState } from "react";
import { CubiclePreview, type CubiclePreviewInput } from "../contract.ts";
import { messages } from "../messages.ts";
import styles from "./cubicle.module.css";
import { PreviewMake } from "./preview-make.tsx";

export const PreviewLauncherPart = plugin("cubicle.boxes").sidePart<undefined>("preview-port");

export function PreviewLauncher({ session, conversation }: SidePartProps<undefined>) {
	const { t } = useMessages(messages);
	const tabs = useSessionTabs();
	const where = useConversationLocation(session, conversation);
	const [opening, setOpening] = useState<ThingId>();
	// Wait for the destination to take focus before retiring the launcher.
	useEffect(() => {
		if (!tabs || !opening || tabs.shown !== `thing:${opening}`) return;
		const launcher = tabs.views.find((view) => view.pane === `side:${PreviewLauncherPart.part}`);
		if (launcher) tabs.close([launcher.pane]);
	}, [tabs, opening]);
	if (where.kind === "loading") return <span>{t("loadingBoxes")}</span>;
	return (
		<PortForm
			session={session}
			preferred={where.kind === "ready" ? where.chosen?.machine : undefined}
			blocked={!tabs || !!opening}
			open={(thing) => {
				tabs?.open({ kind: "thing", thing });
				setOpening(thing);
			}}
		/>
	);
}

export function PortForm({
	session,
	preferred,
	blocked: busy,
	open,
}: {
	session: SessionId;
	preferred: string | undefined;
	blocked: boolean;
	open: (thing: ThingId) => void;
}) {
	const { t } = useMessages(messages);
	const workspace = useWorkspace(session, ["makes"]);
	const held = workspace.kind === "ready" ? workspace.held : undefined;
	const make = held && mayMake(held.data.makes, CubiclePreview) ? held.can.make : undefined;
	const action = useAction(held);
	const [form, setForm] = useState<MakeState<CubiclePreviewInput>>({ kind: "waiting" });

	const previews = useThings(session, { kind: CubiclePreview });
	const rows =
		previews.kind === "ready" ? previews.rows.filter((row) => row.available && row.letIn && !row.hidden) : [];
	const ports = useHeldEach(
		CubiclePreview.contract,
		rows.map(({ thing }) => ({ workspace: session, thing })),
		["box", "port"],
	);
	const loading = previews.kind === "loading" || ports.some((item) => item.kind === "loading");
	const existing =
		form.kind === "ready"
			? rows[
					ports.findIndex(
						(item) =>
							item.kind === "ready" &&
							item.held.data.box === form.input.box &&
							item.held.data.port === form.input.port,
					)
				]?.thing
			: undefined;
	const blocked = action.pending || busy;
	const disabled = blocked || loading || form.kind !== "ready" || (!existing && !make);
	return (
		<form
			className={`${styles.surface} ${styles.previewLauncher}`}
			onSubmit={(event) => {
				event.preventDefault();
				if (disabled || form.kind !== "ready") return;
				void action.run(async (ctx) => {
					if (existing) return open(existing);
					if (!make) return;
					const { thing } = await make.makeThing(
						{ kind: CubiclePreview.name, name: form.name || t("previewTitle"), input: form.input },
						ctx,
					);
					open(thing);
				});
			}}
		>
			<PreviewMake workspace={session} blocked={blocked} onState={setForm} preferred={preferred} launcher />
			<ErrorLine text={action.error ?? (form.kind === "missing" ? form.line : undefined)} />
			<div className={styles.previewSubmit}>
				<span>{existing ? t("reusePreview") : !make && held ? t("previewDenied") : t("previewRotateHint")}</span>
				<Button
					type="submit"
					density="compact"
					iconStart={<PublicIcon />}
					pending={action.pending}
					disabled={disabled}
				>
					{t("openPreview")}
				</Button>
			</div>
		</form>
	);
}

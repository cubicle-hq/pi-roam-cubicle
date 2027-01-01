// Settings UI for `CubicleBox`: shows Box metadata, SSH Gateway target, lifecycle controls
// (Refresh, Start, Pause, Snapshot), and `<MachineSettingsExtras>` (terminals).

import { Button, Field, Input, Stack, Text } from "@earendil-works/elanor-react";
import {
	ArchiveIcon,
	BoltIcon,
	CheckIcon,
	ErrorLine,
	LockIcon,
	RefreshIcon,
	RowList,
	StopCircleIcon,
	type ThingSettingsProps,
	useAction,
	useMessages,
	useMessageText,
	useWatch,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { MachineSettingsExtras } from "@earendil-works/pi-roam/v1/web/environments";
import { useState } from "react";
import type { CubicleBox } from "../contract.ts";
import { messages } from "../messages.ts";
import { CopyField, Resources } from "./box-components.tsx";
import styles from "./cubicle.module.css";
import { EnvironmentPicker } from "./environment-picker.tsx";

export function BoxSettings({ workspace, thing, readOnly, held }: ThingSettingsProps<typeof CubicleBox>) {
	const { t } = useMessages(messages);
	const messageText = useMessageText();
	const edit = held.can.edit;
	const boxId = useWatch(edit?.boxId);

	const org = useWatch(edit?.org);
	const boxState = useWatch(edit?.boxState);
	const size = useWatch(edit?.size);
	const sshHost = useWatch(edit?.sshHost);
	const problem = useWatch(edit?.problem);
	const problemText = problem ? messageText(problem.message) : undefined;

	const environment = useWatch(edit?.environment) ?? "";
	const secrets = held.can.secrets;
	const changing = useAction(secrets);
	const [draft, setDraft] = useState<string>();
	const selected = draft ?? environment;
	const refreshing = useAction(edit);
	const starting = useAction(edit);
	const pausing = useAction(edit);
	const snapshotting = useAction(edit);

	const [snapshotName, setSnapshotName] = useState("");
	const [snapshotNote, setSnapshotNote] = useState("");

	const busy = changing.pending || refreshing.pending || starting.pending || pausing.pending || snapshotting.pending;
	const resolvedState = boxState ?? "unknown";

	const sshCommand = sshHost && boxId ? `ssh ${boxId}@${sshHost}` : undefined;

	return (
		<>
			{edit === undefined || boxId === undefined ? null : (
				<Stack align="stretch" className={styles.surface} data-cubicle-box-settings gap="medium">
					<Resources state={resolvedState} size={size ?? ""} />
					<RowList data={{ "data-cubicle-rows": "" }}>
						{org ? <ValueRow label={t("orgLabel")} value={org} /> : null}
						<ValueRow label={t("environmentLabel")} value={environment || t("noEnvironment")} />
					</RowList>
					<CopyField label={t("boxIdLabel")} value={boxId} />
					{sshCommand ? (
						<CopyField label={t("sshTargetLabel")} value={sshCommand} />
					) : (
						<Text>{t("sshTargetUnavailable")}</Text>
					)}
					{secrets && !readOnly && boxState !== "deleted" && (
						<section className={styles.settingsSection}>
							<h3>
								<LockIcon />
								{t("proxyHeading")}
							</h3>
							<Stack align="stretch" gap="small">
								<EnvironmentPicker workspace={workspace} value={selected} disabled={busy} onChange={setDraft} />
								{environment && selected === environment && (
									<Button hierarchy="secondary" disabled={busy} onClick={() => setDraft("")}>
										{t("detachEnvironment")}
									</Button>
								)}
								{selected !== environment && (
									<>
										<Text>{t("environmentChange")}</Text>
										<Button
											disabled={busy}
											hierarchy="primary"
											onClick={() =>
												changing.run(async (ctx) => {
													await secrets.setEnvironment({ environment: selected || null }, ctx);
													setDraft(undefined);
												})
											}
										>
											{selected ? t("applyEnvironment") : t("confirmDetach")}
										</Button>
										<Button disabled={busy} hierarchy="secondary" onClick={() => setDraft(undefined)}>
											{t("cancel")}
										</Button>
									</>
								)}
								<ErrorLine text={changing.error} />
							</Stack>
						</section>
					)}

					<ErrorLine
						text={
							problemText ? (problem?.details ? `${problemText} (${problem.details})` : problemText) : undefined
						}
					/>

					{readOnly || boxState === "deleted" ? null : (
						<Stack align="stretch" gap="small">
							<div className={styles.actionsRow}>
								<Button
									disabled={busy}
									hierarchy="secondary"
									iconStart={<RefreshIcon />}
									onClick={() => refreshing.run((ctx) => edit.refresh({}, ctx))}
									pending={refreshing.pending}
								>
									{t("refreshBox")}
								</Button>
								{boxState !== "running" && (
									<Button
										disabled={busy}
										hierarchy="primary"
										iconStart={<BoltIcon />}
										onClick={() => starting.run((ctx) => edit.start({}, ctx))}
										pending={starting.pending}
										semantic="positive"
									>
										{t("startBox")}
									</Button>
								)}
								{boxState !== "paused" && (
									<Button
										disabled={busy}
										hierarchy="secondary"
										iconStart={<StopCircleIcon />}
										onClick={() => pausing.run((ctx) => edit.pause({}, ctx))}
										pending={pausing.pending}
									>
										{t("pauseBox")}
									</Button>
								)}
							</div>

							<Field.Root>
								<Field.Label>{t("snapshotName")}</Field.Label>
								<div className={styles.snapshotRow}>
									<Input
										autoComplete="off"
										className={styles.snapshotInput}
										data-cubicle-snapshot-name
										disabled={busy}
										onValueChange={setSnapshotName}
										placeholder={t("snapshotNamePlaceholder")}
										value={snapshotName}
									/>
									<Button
										disabled={busy || snapshotName.trim() === ""}
										hierarchy="secondary"
										iconStart={<ArchiveIcon />}
										onClick={() => {
											setSnapshotNote("");
											snapshotting.run(async (ctx) => {
												const snap = await edit.snapshot({ name: snapshotName.trim() }, ctx);
												setSnapshotName("");
												setSnapshotNote(`${t("snapshotCreated")} (${snap.name})`);
											});
										}}
										pending={snapshotting.pending}
									>
										{t("snapshotBox")}
									</Button>
								</div>
							</Field.Root>
							{snapshotNote ? (
								<div className={styles.statusNotice}>
									<CheckIcon />
									<Text>{snapshotNote}</Text>
								</div>
							) : null}

							<ErrorLine text={refreshing.error} />
							<ErrorLine text={starting.error} />
							<ErrorLine text={pausing.error} />
							<ErrorLine text={snapshotting.error} />
						</Stack>
					)}
				</Stack>
			)}
			<MachineSettingsExtras machine={thing} readOnly={readOnly} workspace={workspace} />
		</>
	);
}

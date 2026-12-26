// Settings UI for `CubicleBox`: shows Box metadata, SSH Gateway target, lifecycle controls
// (Refresh, Start, Pause, Restart, Stop, Try it, Snapshot, Change size, Reset, Delete), and `<MachineSettingsExtras>` (terminals).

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
import { useEffect, useState } from "react";
import { type AwakeHolder, BoxSize, type CubicleBox } from "../contract.ts";
import { messages } from "../messages.ts";
import { fits } from "../shared/fits.ts";
import { CopyField, Resources, useBoxOptions } from "./box-components.tsx";
import styles from "./cubicle.module.css";
import { EnvironmentPicker, useAccountManager } from "./environment-picker.tsx";
import { BoxServices } from "./services.tsx";
import { BoxSnapshots } from "./snapshots.tsx";

export function BoxSettings({ workspace, thing, readOnly, held }: ThingSettingsProps<typeof CubicleBox>) {
	const { t } = useMessages(messages);
	const messageText = useMessageText();
	const edit = held.can.edit;
	const boxId = useWatch(edit?.boxId);
	const boxName = useWatch(edit?.boxName);

	const org = useWatch(edit?.org);
	const boxState = useWatch(edit?.boxState);
	const size = useWatch(edit?.size);
	const sshHost = useWatch(edit?.sshHost);
	const problem = useWatch(edit?.problem);
	const problemText = problem ? messageText(problem.message) : undefined;
	const options = useBoxOptions(useAccountManager(workspace));

	const environment = useWatch(edit?.environment) ?? "";
	const secrets = held.can.secrets;
	const changing = useAction(secrets);
	const [draft, setDraft] = useState<string>();
	const selected = draft ?? environment;
	const refreshing = useAction(edit);
	const starting = useAction(edit);
	const pausing = useAction(edit);
	const snapshotting = useAction(edit);
	const resizing = useAction(edit);
	const restarting = useAction(edit);
	const stopping = useAction(edit);
	const trying = useAction(edit);
	const [command, setCommand] = useState("");
	const [tried, setTried] = useState<{ exitCode: number; log: string }>();
	const [nextSize, setNextSize] = useState<BoxSize>();
	const restoring = held.can.restoring;
	const resetting = useAction(restoring);
	const [resetAsked, setResetAsked] = useState(false);
	const remover = held.can.deleting;
	const deleting = useAction(remover);
	// The name typed to confirm Delete; undefined until Delete is pressed.
	const [typedName, setTypedName] = useState<string>();
	const keeping = useAction(edit);
	// Its own action, so reading the date and holders as the page opens disables no other control.
	const readDeletion = useAction(edit).overlap;
	const [deletion, setDeletion] = useState<{ keep: boolean; deleteAfter: string } | null>();
	const [holders, setHolders] = useState<readonly AwakeHolder[]>([]);

	useEffect(() => {
		if (!edit) {
			return;
		}

		void readDeletion((ctx) => Promise.all([edit.deletion({}, ctx), edit.awakeHolders({}, ctx)])).then((read) => {
			if (read.kind === "done") {
				const [openedDeletion, openedHolders] = read.value;
				setDeletion(openedDeletion);
				setHolders(openedHolders);
			}
		});
	}, [edit, readDeletion]);

	const [snapshotName, setSnapshotName] = useState("");
	const [snapshotNote, setSnapshotNote] = useState("");

	const actions = [changing, refreshing, starting, pausing, snapshotting, resizing, restarting, stopping, trying];
	const busy = deleting.pending || resetting.pending || actions.some((action) => action.pending);
	const resolvedState = boxState ?? "unknown";

	const sshCommand = sshHost && boxId ? `ssh ${boxId}@${sshHost}` : undefined;
	const deleteName = boxName || boxId;

	return (
		<>
			{edit === undefined || boxId === undefined ? null : (
				<Stack align="stretch" className={styles.surface} data-cubicle-box-settings gap="medium">
					<Resources state={resolvedState} size={size ?? ""} info={options.info(size ?? "")} />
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

					{deletion && (deletion.keep || deletion.deleteAfter) ? (
						<div className={styles.actionsRow}>
							<Text>
								{deletion.keep
									? t("kept")
									: t("deletesOn", new Date(deletion.deleteAfter).toLocaleDateString())}
							</Text>
							{readOnly ? null : (
								<Button
									disabled={busy}
									hierarchy="secondary"
									onClick={() =>
										void keeping.run(async (ctx) => {
											await edit.keep({ keep: !deletion.keep }, ctx);
											setDeletion(await edit.deletion({}, ctx));
										})
									}
									pending={keeping.pending}
								>
									{t(deletion.keep ? "stopKeeping" : "keepBox")}
								</Button>
							)}
						</div>
					) : null}
					<ErrorLine text={keeping.error} />
					<AwakeHolders holders={holders} />
					<BoxServices edit={edit} boxState={boxState} readOnly={readOnly} />
					{held.can.restoring && (
						<BoxSnapshots key={snapshotNote} restoring={held.can.restoring} boxId={boxId} readOnly={readOnly} />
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
								{boxState === "running" && (
									<Button
										disabled={busy}
										hierarchy="secondary"
										onClick={() => void restarting.run((ctx) => edit.restart({}, ctx))}
										pending={restarting.pending}
									>
										{t("restartBox")}
									</Button>
								)}
								{boxState !== "paused" && (
									<Button
										disabled={busy}
										hierarchy="secondary"
										onClick={() => void stopping.run((ctx) => edit.pause({ includeMemory: false }, ctx))}
										pending={stopping.pending}
									>
										{t("stopBox")}
									</Button>
								)}
							</div>
							<Text>{t("restartStopHint")}</Text>
							<Field.Root>
								<Field.Label>{t("tryItLabel")}</Field.Label>
								<div className={styles.snapshotRow}>
									<Input
										autoComplete="off"
										className={styles.snapshotInput}
										disabled={busy}
										onValueChange={setCommand}
										placeholder="uname -a"
										value={command}
									/>
									<Button
										disabled={busy || command.trim() === ""}
										hierarchy="secondary"
										onClick={() =>
											void trying.run(async (ctx) => setTried(await edit.tryIt({ command }, ctx)))
										}
										pending={trying.pending}
									>
										{t("tryItRun")}
									</Button>
								</div>
							</Field.Root>
							{tried ? (
								<pre className={styles.serviceLogs}>{`${t("tryItExit", tried.exitCode)}\n${tried.log}`}</pre>
							) : null}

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
							<Field.Root>
								<Field.Label>{t("sizeLabel")}</Field.Label>
								<div className={styles.snapshotRow}>
									<select
										className={styles.select}
										disabled={busy}
										onChange={(event) => {
											const picked = event.target.value;

											if (fits(BoxSize, picked)) {
												setNextSize(picked);
											}
										}}
										value={nextSize ?? size}
									>
										{options.sizes.map(({ value: id, label }) => (
											<option key={id} value={id}>
												{label}
											</option>
										))}
									</select>
									<Button
										disabled={busy || nextSize === undefined || nextSize === size}
										hierarchy="secondary"
										onClick={() => {
											if (nextSize) {
												void resizing.run((ctx) => edit.resize({ size: nextSize }, ctx));
											}
										}}
										pending={resizing.pending}
									>
										{t("changeSize")}
									</Button>
								</div>
								<Text>{t("changeSizeHint")}</Text>
							</Field.Root>
							{/* Only a Box the plugin made has a deletion answer; the server refuses one with no project. */}
							{restoring && deletion ? (
								<div className={styles.actionsRow}>
									{resetAsked ? <Text>{t("resetBoxWarning")}</Text> : null}
									<Button
										disabled={busy}
										hierarchy={resetAsked ? "primary" : "secondary"}
										onClick={() => {
											if (!resetAsked) {
												setResetAsked(true);

												return;
											}

											void resetting.run(async (ctx) => {
												await restoring.reset({}, ctx);
												setResetAsked(false);
											});
										}}
										pending={resetting.pending}
										semantic="negative"
									>
										{t(resetAsked ? "resetBoxForGood" : "resetBox")}
									</Button>
									{resetAsked ? (
										<Button disabled={busy} hierarchy="secondary" onClick={() => setResetAsked(false)}>
											{t("cancel")}
										</Button>
									) : null}
								</div>
							) : null}
							{remover === undefined ? null : typedName === undefined ? (
								<div className={styles.actionsRow}>
									<Button
										disabled={busy}
										hierarchy="secondary"
										onClick={() => setTypedName("")}
										semantic="negative"
									>
										{t("deleteBox")}
									</Button>
								</div>
							) : (
								<Field.Root>
									<Field.Label>{t("deleteBoxConfirm", deleteName ?? "")}</Field.Label>
									<div className={styles.snapshotRow}>
										<Input
											autoComplete="off"
											className={styles.snapshotInput}
											disabled={busy}
											onValueChange={setTypedName}
											value={typedName}
										/>
										<Button
											disabled={busy || typedName !== deleteName}
											hierarchy="primary"
											onClick={() => void deleting.run((ctx) => remover.deleteRemote({}, ctx))}
											pending={deleting.pending}
											semantic="negative"
										>
											{t("deleteBoxForGood")}
										</Button>
										<Button disabled={busy} hierarchy="secondary" onClick={() => setTypedName(undefined)}>
											{t("cancel")}
										</Button>
									</div>
								</Field.Root>
							)}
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
							<ErrorLine text={resizing.error} />
							<ErrorLine text={restarting.error} />
							<ErrorLine text={stopping.error} />
							<ErrorLine text={trying.error} />
							<ErrorLine text={resetting.error} />
							<ErrorLine text={deleting.error} />
						</Stack>
					)}
				</Stack>
			)}
			<MachineSettingsExtras machine={thing} readOnly={readOnly} workspace={workspace} />
		</>
	);
}

/** Who holds a Box awake with a lease, each until its time: another plugin by name, or a chat's tool call. */
export function AwakeHolders({ holders }: { holders: readonly AwakeHolder[] }) {
	const { t } = useMessages(messages);

	return holders.map(({ holder, until }) => (
		<Text key={holder}>{t("heldAwakeBy", holder || t("aChatsToolCall"), new Date(until).toLocaleTimeString())}</Text>
	));
}

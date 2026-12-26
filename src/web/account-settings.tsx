// Settings UI for `CubicleAccount` (Global → Cubicle):
// lets Admins configure the Cubicle API key (stored in `pi.secrets`), org,
// SSH identity file, default Box size/base image, and inspect/clear the pinned SSH Gateway host key.

import {
	Button,
	CopyButton,
	Field,
	IconButton,
	Input,
	Modal,
	Notice,
	Stack,
	Switch,
	Text,
} from "@earendil-works/elanor-react";
import {
	CheckIcon,
	CloudSyncIcon,
	ConfirmPopover,
	EditIcon,
	ErrorLine,
	FolderIcon,
	KeyIcon,
	LinkIcon,
	LockIcon,
	LogoutIcon,
	MoreHorizIcon,
	OpenInNewIcon,
	PiMark,
	RefreshIcon,
	RowList,
	SettingsIcon,
	TerminalIcon,
	type ThingSettingsProps,
	useAction,
	useMessages,
	useMessageText,
	useWatch,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import {
	type ApprovalLink,
	type BaseImage,
	type BoxSize,
	type CubicleAccount,
	type DeletedChatBox,
	type ListedRemoteBox,
	type RemoteBoxAction,
	validBoxName,
} from "../contract.ts";
import { messages } from "../messages.ts";
import { boxDashboardUrl, PROD_API_URL } from "../shared/controller.ts";
import { BoxOptionRows, CompactSize, defaultImageId, Status, useBoxOptions } from "./box-components.tsx";
import styles from "./cubicle.module.css";
import { Projects, SecretHelp } from "./projects.tsx";

export function AccountSettings({ held, readOnly }: ThingSettingsProps<typeof CubicleAccount>) {
	const { t } = useMessages(messages);
	const messageText = useMessageText();
	const manage = held.can.manage;
	const options = useBoxOptions(manage);
	const controllerUrl = useWatch(manage?.controllerUrl);
	const owner = useWatch(manage?.secretOwner);
	const writer = useWatch(manage?.secretExpiry);
	const configured = useWatch(manage?.configured);
	const fingerprint = useWatch(manage?.managedFingerprint);
	const expires = useWatch(manage?.expiresAt);
	const org = useWatch(manage?.org);
	const sshIdentityFile = useWatch(manage?.sshIdentityFile);
	const defaultSize = useWatch(manage?.defaultSize);
	const defaultBaseImage = useWatch(manage?.defaultBaseImage);
	const gatewayFingerprint = useWatch(manage?.gatewayFingerprint);
	const problem = useWatch(manage?.problem);
	const problemText = problem ? messageText(problem.message) : undefined;
	// checkConnection sets this problem when the grant lacks Box deletion; the connection still works.
	const needsReconnect = problem?.message.key === "reconnectForPermissions";

	const connection = useAction(manage);
	const secretAccess = useAction(manage);
	const switchId = useId();
	const canManageSecrets = !!writer && Date.parse(writer) > Date.now();
	const [approval, setApproval] = useState<ApprovalLink>();
	const poll = connection.run;
	useEffect(() => {
		if (!approval || !manage || readOnly) return;
		let active = true;
		async function check() {
			if (!manage || !approval) return;
			const result = await poll((ctx) => manage.pollConnect({ userCode: approval.userCode }, ctx));
			if (!active) return;
			if (result.kind === "failed" || (result.kind === "done" && result.value)) {
				setApproval(undefined);

				setApiKeyDraft("");
				setOrgDraft(undefined);
				setSshIdentityDraft(undefined);
			} else timer = setTimeout(check, approval.interval);
		}
		let timer = setTimeout(check, approval.interval);
		return () => {
			active = false;
			clearTimeout(timer);
		};
	}, [approval, manage, poll, readOnly]);
	const saving = useAction(manage);
	const defaults = useAction(manage);
	const disconnecting = useAction(manage);
	const listing = useAction(manage);
	const [editing, setEditing] = useState<ListedRemoteBox>();
	const health = useAction(manage);
	const [revision, refresh] = useState(0);
	// Both Box tables list again when this Pi's made Boxes change, such as after Delete now or a chat's deletion.
	const madeChanges = useWatch(manage?.madeChanges);
	useEffect(() => {
		if (madeChanges) {
			refresh((n) => n + 1);
		}
	}, [madeChanges]);
	const connectionKey = JSON.stringify([controllerUrl, org, fingerprint, revision]);
	const [snapshot, setSnapshot] = useState<{ connectionKey: string; boxes: readonly ListedRemoteBox[] }>();
	const remoteBoxes = snapshot?.connectionKey === connectionKey ? snapshot.boxes : undefined;
	const list = listing.overlap;
	const check = health.overlap;
	const active = configured && !approval;
	useEffect(() => {
		setSnapshot(undefined);
		if (!active || !manage) return;
		let disposed = false;
		let running = false;
		const update = async () => {
			if (running || disposed) return;
			running = true;
			const rows = list((ctx) => manage.listRemoteBoxes({}, ctx)).then((result) => {
				if (!disposed && result.kind === "done") setSnapshot({ connectionKey, boxes: result.value });
			});
			await Promise.all([rows, readOnly ? undefined : check((ctx) => manage.checkConnection({}, ctx))]);
			running = false;
		};
		const focus = () => {
			if (document.visibilityState !== "hidden") void update();
		};
		queueMicrotask(update);
		window.addEventListener("focus", focus);
		return () => {
			disposed = true;
			window.removeEventListener("focus", focus);
		};
	}, [active, manage, readOnly, list, check, connectionKey]);

	const [apiKeyDraft, setApiKeyDraft] = useState("");
	const [orgDraft, setOrgDraft] = useState<string | undefined>(undefined);
	const [sshIdentityDraft, setSshIdentityDraft] = useState<string | undefined>(undefined);
	const [sizeDraft, setSizeDraft] = useState<BoxSize | undefined>(undefined);
	const [imageDraft, setImageDraft] = useState<BaseImage | undefined>(undefined);
	// Roam's status slot sits below the subtitle. Keep actions in this settings
	// face's own title row, falling back to the section when the host supplies no head.
	const [header, setHeader] = useState<Element | null>(null);
	const locateHeader = useCallback((section: HTMLElement | null) => {
		setHeader(section?.closest("[data-things-thing-settings]")?.querySelector(":scope > [data-things-head]") ?? null);
	}, []);
	const [saved, setSaved] = useState(false);

	if (manage === undefined || configured === undefined) return null;

	const effectiveOrg = orgDraft ?? org ?? "";
	const effectiveIdentity = sshIdentityDraft ?? sshIdentityFile ?? "";
	const effectiveSize = sizeDraft ?? defaultSize ?? "default";
	const effectiveImage = imageDraft ?? defaultBaseImage ?? "";

	const busy =
		!!approval ||
		connection.pending ||
		secretAccess.pending ||
		saving.pending ||
		defaults.pending ||
		disconnecting.pending;

	const onSave = () => {
		setSaved(false);
		saving.run(async (ctx) => {
			await manage.configure(
				{
					...(apiKeyDraft.trim() === "" ? {} : { apiKey: apiKeyDraft.trim() }),
					org: effectiveOrg.trim(),
					sshIdentityFile: effectiveIdentity.trim(),
				},
				ctx,
			);
			setApiKeyDraft("");
			setOrgDraft(undefined);
			setSshIdentityDraft(undefined);

			refresh((n) => n + 1);
			setSaved(true);
		});
	};

	const defaultsChanged = effectiveSize !== (defaultSize ?? "default") || effectiveImage !== (defaultBaseImage ?? "");
	const onSaveDefaults = () => {
		defaults.run(async (ctx) => {
			await manage.configure({ defaultSize: effectiveSize, defaultBaseImage: effectiveImage }, ctx);
			setSizeDraft(undefined);
			setImageDraft(undefined);
		});
	};

	const onDisconnect = () => {
		setSaved(false);
		disconnecting.run(async (ctx) => {
			await manage.disconnect({}, ctx);
			setSizeDraft(undefined);
			setImageDraft(undefined);

			setSshIdentityDraft(undefined);
			setOrgDraft(undefined);
			setApiKeyDraft("");
		});
	};

	const onConnect = () => {
		setSaved(false);
		void connection.run(async (ctx) => setApproval(await manage.beginConnect({ allowEnvironments: true }, ctx)));
	};

	const customController = controllerUrl && controllerUrl !== PROD_API_URL ? controllerUrl : undefined;
	const failed = configured && (health.error || listing.error || (!needsReconnect && problemText));
	const controls = (
		<div className={styles.connectionHeader}>
			<Status
				state={approval ? "starting" : failed ? "failed" : configured ? "running" : "paused"}
				label={t(
					approval
						? "awaitingApproval"
						: failed
							? "connectionFailed"
							: configured
								? "accountConfigured"
								: "accountNotConfigured",
				)}
			/>
			{!readOnly && !approval && (
				<div className={styles.connectionActions}>
					{(!configured || fingerprint) && (
						<Button
							density="compact"
							hierarchy={configured ? "tertiary" : "primary"}
							iconStart={configured ? <CloudSyncIcon /> : <LinkIcon />}
							disabled={busy}
							onClick={onConnect}
						>
							{t(configured ? "renew" : "connect")}
						</Button>
					)}
					{configured && (
						<Button
							density="compact"
							disabled={busy}
							hierarchy="tertiary"
							iconStart={<LogoutIcon />}
							onClick={onDisconnect}
							pending={disconnecting.pending}
							semantic="negative"
						>
							{t("disconnectAccount")}
						</Button>
					)}
				</div>
			)}
		</div>
	);
	return (
		<Stack align="stretch" className={styles.surface} data-cubicle-account gap="medium">
			<section ref={locateHeader} className={styles.connection}>
				{header ? createPortal(controls, header) : controls}
				{!configured && !approval && <Text>{t("connectHint")}</Text>}
				{(configured || customController) && (
					<RowList data={{ "data-cubicle-rows": "" }}>
						{configured && org && <ValueRow label={t("orgLabel")} value={org} />}
						{configured && (
							<ValueRow label={t("accessMethod")} value={t(fingerprint ? "managedAccess" : "manualAccess")} />
						)}
						{configured && expires && (
							<ValueRow label={t("expires")} value={new Date(expires).toLocaleDateString()} />
						)}
						{customController && (
							<ValueRow
								label={t("controllerUrl")}
								value={
									<span className={styles.controller}>
										<span title={customController}>{customController}</span>
										<CopyButton value={customController} />
									</span>
								}
							/>
						)}
					</RowList>
				)}
				{approval ? (
					<>
						<Text>{t("approval")}</Text>
						<div className={styles.approvalCode}>{approval.userCode}</div>
						<div className={styles.actionsRow}>
							<a className={styles.approvalLink} href={approval.url} target="_blank" rel="noopener noreferrer">
								{t("approve")}
							</a>
							<Button hierarchy="secondary" disabled={connection.pending} onClick={() => setApproval(undefined)}>
								{t("cancel")}
							</Button>
						</div>
					</>
				) : null}
				{active && needsReconnect && (
					<Notice.Root semantic="warning" live={false}>
						<Notice.Icon />
						<Notice.Title>{problemText}</Notice.Title>
						{!readOnly && (
							<Notice.Actions>
								<Notice.Action disabled={busy} onClick={onConnect}>
									{t("reconnect")}
								</Notice.Action>
							</Notice.Actions>
						)}
					</Notice.Root>
				)}
				{active && <ErrorLine text={health.error} />}
				<ErrorLine text={connection.error} />
				<ErrorLine text={disconnecting.error} />
				<ErrorLine
					text={
						!listing.error && !health.error && !needsReconnect && problemText
							? problem?.details
								? `${problemText} (${problem.details})`
								: problemText
							: undefined
					}
				/>
			</section>
			{!approval ? (
				<>
					{configured && (
						<section className={styles.settingsSection}>
							<div className={styles.sectionHeader}>
								<h3>
									<PiMark size={16} />
									{t("remoteBoxesHeading")}
								</h3>
								<IconButton
									title={t("refreshBoxes")}
									aria-label={t("refreshBoxes")}
									disabled={busy || listing.pending || health.pending}
									onClick={() => refresh((n) => n + 1)}
								>
									<RefreshIcon />
								</IconButton>
							</div>
							<ErrorLine text={listing.error} />

							{editing && !readOnly && (
								<BoxActionsDialog
									key={connectionKey + editing.id}
									box={editing}
									options={options}
									dashboardUrl={boxDashboardUrl(controllerUrl, editing.org, editing.id)}
									manage={manage}
									close={() => setEditing(undefined)}
									saved={() => refresh((n) => n + 1)}
								/>
							)}
							{remoteBoxes?.length ? (
								<div className={styles.boxTableScroll}>
									<table
										className={styles.boxTable}
										data-actions={!readOnly || undefined}
										aria-label={t("remoteBoxesHeading")}
									>
										<thead>
											<tr>
												<th scope="col">{t("boxColumn")}</th>
												<th scope="col">{t("project")}</th>
												<th scope="col" className={styles.sizeColumn}>
													{t("sizeLabel")}
												</th>
												<th scope="col" className={styles.statusColumn}>
													{t("statusColumn")}
												</th>
												{!readOnly && <th scope="col">{t("keyActions")}</th>}
											</tr>
										</thead>
										<tbody>
											{remoteBoxes.map((box) => (
												<tr key={box.id}>
													<th scope="row">
														<span>{box.org === org ? box.name : `${box.org}/${box.name}`}</span>
													</th>
													<td>
														{box.environment ? (
															<span
																className={styles.boxProject}
																title={t("boxProject", box.environment)}
															>
																<FolderIcon />
																<span>{box.environment}</span>
															</span>
														) : (
															<span className={styles.boxProject}>—</span>
														)}
													</td>
													<td>
														<CompactSize size={box.size} info={options.info(box.size)} />
													</td>
													<td>
														<Status state={box.state} compact />
													</td>
													{!readOnly && (
														<td>
															<IconButton
																aria-label={t("actionsForBox", box.name)}
																title={t("actionsForBox", box.name)}
																aria-haspopup="dialog"
																disabled={busy || (box.state !== "running" && box.state !== "paused")}
																onClick={() => setEditing(box)}
															>
																<MoreHorizIcon />
															</IconButton>
														</td>
													)}
												</tr>
											))}
										</tbody>
									</table>
								</div>
							) : (
								!listing.error && <Text>{t(remoteBoxes ? "noRemoteBoxes" : "loadingBoxes")}</Text>
							)}
						</section>
					)}
					{configured && <DeletedChatBoxes key={connectionKey} manage={manage} readOnly={readOnly} />}
					{configured && !readOnly ? (
						<section className={styles.settingsSection}>
							<h3>
								<SettingsIcon />
								{t("boxDefaults")}
							</h3>
							<table className={styles.settingsTable} aria-label={t("boxDefaults")}>
								<tbody>
									<BoxOptionRows
										options={options}
										account
										size={effectiveSize}
										image={effectiveImage || defaultImageId}
										disabled={busy}
										onSize={(value) => setSizeDraft(value || undefined)}
										onImage={(img) => setImageDraft(img === defaultImageId && !defaultBaseImage ? "" : img)}
									/>
								</tbody>
							</table>
							{defaultsChanged ? (
								<div className={styles.actionsRow}>
									<Button
										iconStart={<CheckIcon />}
										disabled={busy}
										pending={defaults.pending}
										onClick={onSaveDefaults}
									>
										{t("saveDefaults")}
									</Button>
								</div>
							) : null}
							<ErrorLine text={defaults.error} />
						</section>
					) : null}
					{configured && fingerprint && owner && !readOnly && org && controllerUrl && (
						<section className={styles.settingsSection}>
							<div className={styles.sectionHeader}>
								<h3>
									<LockIcon />
									{t("proxyHeading")}
								</h3>
								<div className={styles.secretAccess}>
									<label htmlFor={switchId}>{t("manageKeys")}</label>
									<SecretHelp label={t("secretAccessHelp")} hint={t("secretAccessHint")} />
									<Switch.Root
										id={switchId}
										aria-description={t("secretAccessHint")}
										checked={canManageSecrets}
										disabled={busy || writer === undefined}
										onCheckedChange={(enabled) =>
											void secretAccess.run(async (ctx) => {
												if (enabled) setApproval(await manage.authorizeSecrets({}, ctx));
												else await manage.revokeSecrets({}, ctx);
											})
										}
									>
										<Switch.Thumb />
									</Switch.Root>
								</div>
							</div>
							<ErrorLine text={secretAccess.error} />
							{canManageSecrets && (
								<Projects
									key={writer + org + controllerUrl}
									manage={manage}
									org={org}
									endpoint={controllerUrl}
								/>
							)}
						</section>
					)}
					{!readOnly && !fingerprint ? (
						<section key={String(configured)} className={styles.settingsSection}>
							<h3>
								<KeyIcon />
								{t(configured ? "credentials" : "advanced")}
							</h3>
							<Stack align="stretch" gap="medium">
								<Field.Root>
									<Field.Label>{t("apiKeyLabel")}</Field.Label>
									<Input
										autoComplete="off"
										data-cubicle-api-key
										disabled={busy}
										onValueChange={setApiKeyDraft}
										placeholder={configured ? "••••••••" : t("apiKeyPlaceholder")}
										type="password"
										value={apiKeyDraft}
									/>
									<Field.Description>{t("apiKeyHint")}</Field.Description>
								</Field.Root>

								<Field.Root>
									<Field.Label>{t("orgLabel")}</Field.Label>
									<Input
										autoComplete="off"
										data-cubicle-org
										disabled={busy}
										onValueChange={setOrgDraft}
										value={effectiveOrg}
									/>
									<Field.Description>{t("orgHint")}</Field.Description>
								</Field.Root>

								<Field.Root>
									<Field.Label>{t("sshIdentityLabel")}</Field.Label>
									<Input
										autoComplete="off"
										data-cubicle-ssh-identity
										disabled={busy}
										onValueChange={setSshIdentityDraft}
										placeholder="~/.ssh/id_ed25519"
										value={effectiveIdentity}
									/>
									<Field.Description>{t("sshIdentityHint")}</Field.Description>
								</Field.Root>

								<div className={styles.actionsRow}>
									<Button
										disabled={busy || (!configured && !apiKeyDraft.trim())}
										hierarchy="primary"
										iconStart={<CheckIcon />}
										onClick={onSave}
										pending={saving.pending}
									>
										{t("saveAccount")}
									</Button>
									{saved && !apiKeyDraft && orgDraft === undefined && sshIdentityDraft === undefined ? (
										<Text>{t("savedNotice")}</Text>
									) : null}
								</div>
								<ErrorLine text={saving.error} />
							</Stack>
						</section>
					) : null}

					{configured && (
						<section className={styles.settingsSection}>
							<h3>
								<TerminalIcon />
								{t("sshSecurity")}
							</h3>
							<table className={styles.settingsTable} aria-label={t("sshSecurity")}>
								<tbody>
									{fingerprint && <Fingerprint label={t("managedKey")} value={fingerprint} />}
									{gatewayFingerprint ? (
										<Fingerprint label={t("gatewayTrustLabel")} value={gatewayFingerprint} />
									) : (
										<tr>
											<th scope="row">{t("gatewayTrustLabel")}</th>
											<td>{t("gatewayTrustNone")}</td>
										</tr>
									)}
								</tbody>
							</table>
							{fingerprint ? (
								<span className={styles.sshHint}>{t("managedSshHint")}</span>
							) : fingerprint === "" && gatewayFingerprint && !readOnly ? (
								<ConfirmPopover
									key={gatewayFingerprint}
									trigger={
										<Button
											className={styles.linkAction}
											density="compact"
											hierarchy="tertiary"
											iconStart={<LockIcon />}
											disabled={busy}
										>
											{t("clearGatewayTrust")}
										</Button>
									}
									title={t("clearGatewayTitle")}
									text={t("clearGatewayHint")}
									act={t("forgetGateway")}
									onConfirm={async (ctx) => {
										await manage.clearGatewayTrust({}, ctx);
									}}
								/>
							) : null}
						</section>
					)}
				</>
			) : null}
		</Stack>
	);
}

function Fingerprint({ label, value }: { label: string; value: string }) {
	return (
		<tr>
			<th scope="row">{label}</th>
			<td>
				<div className={styles.fingerprint}>
					<code title={value}>{value}</code>
					<CopyButton value={value} />
				</div>
			</td>
		</tr>
	);
}

type Manage = NonNullable<ThingSettingsProps<typeof CubicleAccount>["held"]["can"]["manage"]>;

/** Boxes of deleted chats, each with the date the sweep deletes it and Delete now (PRD D7); nothing while there are none. */
function DeletedChatBoxes({ manage, readOnly }: { manage: Manage; readOnly: boolean | undefined }) {
	const { t } = useMessages(messages);
	const listing = useAction(manage);
	const deleting = useAction(manage);
	const [boxes, setBoxes] = useState<readonly DeletedChatBox[]>([]);
	const list = listing.overlap;

	const load = useCallback(
		() =>
			list((ctx) => manage.deletedChatBoxes({}, ctx)).then((read) => read.kind === "done" && setBoxes(read.value)),
		[list, manage],
	);

	const dayOf = (iso: string) => (iso ? new Date(iso).toLocaleDateString() : "—");

	useEffect(() => void load(), [load]);

	if (boxes.length === 0) {
		return <ErrorLine text={listing.error} />;
	}

	return (
		<section className={styles.settingsSection}>
			<h3>{t("deletedChatsHeading")}</h3>
			<table className={styles.boxTable} aria-label={t("deletedChatsHeading")}>
				<thead>
					<tr>
						<th scope="col">{t("boxColumn")}</th>
						<th scope="col">{t("chatDeletedColumn")}</th>
						<th scope="col">{t("deleteAfterColumn")}</th>
						{!readOnly && <th scope="col">{t("keyActions")}</th>}
					</tr>
				</thead>
				<tbody>
					{boxes.map((box) => (
						<tr key={box.id}>
							<th scope="row">{box.name}</th>
							<td>{dayOf(box.chatDeletedAt)}</td>
							<td>{dayOf(box.deleteAfter)}</td>
							{!readOnly && (
								<td>
									<Button
										density="compact"
										disabled={deleting.pending}
										hierarchy="tertiary"
										onClick={() =>
											void deleting.run(async (ctx) => {
												await manage.deleteChatBox({ id: box.id }, ctx);
												await load();
											})
										}
										semantic="negative"
									>
										{t("deleteNow")}
									</Button>
								</td>
							)}
						</tr>
					))}
				</tbody>
			</table>
			<ErrorLine text={listing.error ?? deleting.error} />
		</section>
	);
}

function BoxActionsDialog({
	dashboardUrl,
	box,
	options,
	manage,
	close,
	saved,
}: {
	dashboardUrl: string | undefined;
	box: ListedRemoteBox;
	options: ReturnType<typeof useBoxOptions>;
	manage: Manage;
	close: () => void;
	saved: () => void;
}) {
	const { t } = useMessages(messages);
	const [name, setName] = useState(box.name);
	const { run, error, pending } = useAction(manage);
	const dirty = name !== box.name;
	const valid = dirty && validBoxName(name);
	const running = box.state === "running";
	const changeBox = (change: RemoteBoxAction["change"]) =>
		run(async (ctx) => {
			await manage.changeRemoteBox({ id: box.id, org: box.org, name: box.name, change }, ctx);
			close();
			saved();
		});
	return (
		<Modal.Root
			open
			onOpenChange={(open) => {
				if (!open && !pending) close();
			}}
		>
			<Modal.Portal>
				<Modal.Backdrop />
				<Modal.Viewport>
					<Modal.Popup className={`${styles.surface} ${styles.boxDialog}`}>
						<Modal.Title className={styles.boxDialogTitle}>
							<SettingsIcon />
							{t("actionsForBox", box.name)}
						</Modal.Title>
						<form
							onSubmit={(event) => {
								event.preventDefault();
								if (!valid || pending) return;
								void changeBox({ kind: "rename", name });
							}}
						>
							<Modal.Body>
								<table className={styles.settingsTable} aria-label={t("actionsForBox", box.name)}>
									<tbody>
										<tr>
											<th scope="row">{t("statusColumn")}</th>
											<td>
												<div className={styles.sectionHeader}>
													<Status state={box.state} />
													<Button
														type="button"
														hierarchy="tertiary"
														density="compact"
														iconStart={
															<svg
																aria-hidden="true"
																viewBox="0 0 16 16"
																width="16"
																height="16"
																fill="currentColor"
															>
																{running ? (
																	<path d="M3 2h3.5v12H3zm6.5 0H13v12H9.5z" />
																) : (
																	<path d="M4 2v12l10-6z" />
																)}
															</svg>
														}
														disabled={pending || dirty}
														pending={pending && !dirty}
														onClick={() => changeBox({ kind: running ? "pause" : "start" })}
													>
														{running ? t("pauseBox") : t("startBox")}
													</Button>
												</div>
											</td>
										</tr>
										<tr>
											<th scope="row">{t("boxNameLabel")}</th>
											<td>
												<Input
													aria-label={t("boxNameLabel")}
													value={name}
													onValueChange={setName}
													disabled={pending}
													aria-invalid={dirty && !valid}
												/>
												{dirty && (
													<div className={styles.renameNote}>
														{valid ? t("renameHint", box.name) : t("renameRules")}
													</div>
												)}
											</td>
										</tr>
										<tr>
											<th scope="row">{t("sizeLabel")}</th>
											<td>
												<CompactSize size={box.size} info={options.info(box.size)} />
											</td>
										</tr>
										{box.environment && (
											<tr>
												<th scope="row">{t("project")}</th>
												<td>
													<span className={styles.boxProject}>
														<FolderIcon />
														<span>{box.environment}</span>
													</span>
												</td>
											</tr>
										)}
									</tbody>
								</table>
								<ErrorLine text={error} />
							</Modal.Body>
							<Modal.Actions className={styles.boxDialogActions}>
								{dashboardUrl && !dirty && (
									<a
										className={styles.dashboardLink}
										href={dashboardUrl}
										target="_blank"
										rel="noopener noreferrer"
									>
										<OpenInNewIcon />
										{t("openInCubicle")}
									</a>
								)}
								<Button type="button" hierarchy="secondary" disabled={pending} onClick={close}>
									{dirty ? t("cancel") : t("close")}
								</Button>
								{dirty && (
									<Button
										type="submit"
										hierarchy="primary"
										iconStart={<EditIcon />}
										pending={pending}
										disabled={pending || !valid}
									>
										{t("renameAction")}
									</Button>
								)}
							</Modal.Actions>
						</form>
					</Modal.Popup>
				</Modal.Viewport>
			</Modal.Portal>
		</Modal.Root>
	);
}

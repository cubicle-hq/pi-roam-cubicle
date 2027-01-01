import { Button, IconButton, Input, Modal, Stack, Text, Tooltip } from "@earendil-works/elanor-react";
import {
	AddIcon,
	DeleteIcon,
	EditIcon,
	ErrorLine,
	FolderIcon,
	InfoIcon,
	RefreshIcon,
	type ThingSettingsProps,
	UploadFileIcon,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { CubicleAccount, ProjectEdit, ProxyEnvironment, ProxyRule } from "../contract.ts";
import { messages } from "../messages.ts";
import { parseEnv, providers, splitList, validName, validValue } from "../shared/projects.ts";
import styles from "./cubicle.module.css";

export function SecretHelp({ label, hint }: { label: string; hint: string }) {
	return (
		<Tooltip.Root>
			<Tooltip.Trigger render={<IconButton aria-label={label} />}>
				<InfoIcon />
			</Tooltip.Trigger>
			<Tooltip.Portal>
				<Tooltip.Positioner>
					<Tooltip.Popup className={styles.secretTip}>{hint}</Tooltip.Popup>
				</Tooltip.Positioner>
			</Tooltip.Portal>
		</Tooltip.Root>
	);
}

type Manage = NonNullable<ThingSettingsProps<typeof CubicleAccount>["held"]["can"]["manage"]>;
type Source = { id: string; rule: ProxyRule };
type Draft = {
	rule: ProxyRule;
	hosts: string;
	methods: string;
	paths: string;
	custom: boolean;
	value: string;
	selected: boolean;
	source?: string;
	remove?: boolean;
	imported?: boolean;
	original?: boolean;
};
function draft(name = "", value = "", rule?: ProxyRule): Draft {
	const [host, auth] = (Object.hasOwn(providers, name) ? providers[name] : undefined) ?? ["", "bearer"];
	return {
		rule: rule ?? { name, auth, hosts: host ? [host] : [], methods: [], paths: [], mode: "reference" },
		hosts: rule?.hosts.join(", ") ?? host,
		methods: rule?.methods.join(", ") ?? "",
		paths: rule?.paths.join(", ") ?? "",
		custom: !!rule,
		value,
		selected: true,
	};
}
type ProjectProps = { manage: Manage; org: string; endpoint: string };

export function Projects(props: ProjectProps) {
	const { t } = useMessages(messages);
	const { manage } = props;
	const [items, setItems] = useState<readonly ProxyEnvironment[]>();
	const [sources, setSources] = useState<readonly Source[]>([]);
	const [creating, setCreating] = useState(false);
	const [created, setCreated] = useState("");
	const { run: load, error, pending } = useAction(manage);
	const { run: loadSources, error: sourceError } = useAction(manage);
	const refresh = useCallback(() => {
		return load(async (ctx) => {
			const list = await manage.listEnvironments({}, ctx);
			setItems(list.filter((i) => i.name.startsWith("pi-") && !i.directSecrets && !i.plainVariables));
		});
	}, [load, manage]);
	useEffect(() => {
		let disposed = false;
		queueMicrotask(() => {
			if (disposed) return;
			void refresh();
			void loadSources(async (ctx) => setSources(await manage.sources({}, ctx)));
		});
		return () => {
			disposed = true;
		};
	}, [refresh, manage, loadSources]);

	function saved(result: ProxyEnvironment) {
		setItems((previous) =>
			previous?.some((item) => item.name === result.name)
				? previous.map((item) => (item.name === result.name ? result : item))
				: [result, ...(previous ?? [])],
		);
	}
	return (
		<Stack align="stretch" gap="small">
			<ErrorLine text={error} />
			<ErrorLine text={sourceError} />
			{!items ? (
				error ? (
					<Button hierarchy="tertiary" iconStart={<RefreshIcon />} pending={pending} onClick={refresh}>
						{t("refreshBox")}
					</Button>
				) : (
					<Text>{t("loadingProjects")}</Text>
				)
			) : (
				<>
					{creating ? (
						<ProjectEditor
							{...props}
							sources={sources}
							items={items}
							cancel={() => setCreating(false)}
							saved={(result) => {
								saved(result);
								setCreating(false);
								setCreated(result.name);
							}}
						/>
					) : (
						<div className={styles.sectionHeader}>
							{!items.length && <span className={styles.projectHint}>{t("noProjects")}</span>}
							<Button
								className={styles.linkAction}
								density="compact"
								iconStart={<AddIcon />}
								hierarchy="tertiary"
								onClick={() => setCreating(true)}
							>
								{t("newProject")}
							</Button>
						</div>
					)}
					{items.map((current) => (
						<ProjectEditor
							key={current.name}
							{...props}
							sources={sources}
							current={current}
							saved={saved}
							created={created === current.name}
						/>
					))}
				</>
			)}
		</Stack>
	);
}

type EditorProps = ProjectProps & {
	sources: readonly Source[];
	saved: (result: ProxyEnvironment) => void;
} & (
		| { current: ProxyEnvironment; created: boolean }
		| { current?: undefined; items: readonly ProxyEnvironment[]; cancel: () => void }
	);

function ProjectEditor(props: EditorProps) {
	const { manage, org, endpoint, sources, current } = props;
	const { t } = useMessages(messages);
	const hintId = useId();
	const fileInput = useRef<HTMLInputElement>(null);
	const action = useAction(manage);
	const [slug, setSlug] = useState("");
	const [rows, setRows] = useState<Draft[]>([]);
	const [reading, setReading] = useState(false);
	const busy = reading || action.pending;
	const [notice, setNotice] = useState(current && props.created ? t("published", current.name) : "");
	const [confirmed, confirm] = useState(false);
	const existing = current?.name;
	const project = existing || `pi-${slug}`;
	const duplicate = !current && props.items.some((item) => item.name === project);
	const edits: ProjectEdit["changes"][number][] = [];
	function edit(next: Draft[]) {
		setRows(next);
		confirm(false);
		setNotice("");
	}
	const selected = rows.filter((row) => row.selected);
	for (const row of selected) {
		const hosts = splitList(row.hosts),
			methods = splitList(row.methods),
			paths = splitList(row.paths);
		if (
			!validName(row.rule.name) ||
			!hosts.length ||
			(!row.source && !row.remove && !validValue(row.value)) ||
			(row.rule.mode === "automatic" && (!paths.length || !methods.length))
		)
			continue;
		edits.push({
			rule: { ...row.rule, hosts, paths, methods },
			input: row.remove ? null : row.source ? { source: row.source } : { value: row.value },
		});
	}
	const valid =
		!duplicate &&
		/^pi-[a-z0-9][a-z0-9-]{0,59}$/.test(project) &&
		selected.length > 0 &&
		selected.length <= 64 &&
		edits.length === selected.length &&
		new Set(edits.map((e) => e.rule.name)).size === edits.length;
	const open = !current || rows.length > 0;
	function close() {
		if (busy) return;
		if (current) edit([]);
		else props.cancel();
	}
	const controls = (
		<>
			{" "}
			<div className={styles.actionsRow}>
				<Button
					className={styles.linkAction}
					density="compact"
					hierarchy="tertiary"
					iconStart={<AddIcon />}
					disabled={busy}
					onClick={() => edit([...rows, draft()])}
				>
					{t("addSecret")}
				</Button>
				<Button
					className={styles.linkAction}
					density="compact"
					hierarchy="tertiary"
					iconStart={<UploadFileIcon />}
					disabled={busy}
					onClick={() => fileInput.current?.click()}
				>
					{t("importEnv")}
				</Button>
				<input
					ref={fileInput}
					hidden
					type="file"
					aria-label={t("importEnv")}
					disabled={busy}
					onChange={async (e) => {
						const file = e.currentTarget.files?.[0];
						e.currentTarget.value = "";
						if (!file) return;
						setReading(true);
						try {
							if (file.size > 131072) throw new Error();
							const entries = parseEnv(await file.text());
							edit([
								...rows,
								...Array.from(entries, ([name, value]) => ({
									...draft(
										name,
										value,
										current?.rules.find((r) => r.name === name),
									),
									selected: false,
									imported: true,
								})),
							]);
						} catch {
							setNotice(t("badEnv"));
						} finally {
							setReading(false);
						}
					}}
				/>
			</div>
			{sources.length > 0 && (
				<select
					className={styles.select}
					disabled={busy}
					aria-label={t("fromPi")}
					value=""
					onChange={(e) => {
						const source = sources.find((s) => s.id === e.target.value);
						if (source) edit([...rows, { ...draft(source.rule.name, "", source.rule), source: source.id }]);
					}}
				>
					<option value="">{t("fromPi")}</option>
					{sources.map((s) => (
						<option key={s.id}>{s.id}</option>
					))}
				</select>
			)}
		</>
	);
	const first = rows[0];
	const title = !current
		? t("newProject")
		: rows.length !== 1 || first?.imported
			? t("importEnv")
			: first?.remove
				? t("removeSecret")
				: first?.original
					? t("editSecret")
					: t("addSecret");
	return (
		<>
			{current && (
				<section className={styles.project} aria-labelledby={hintId}>
					<h4 className={styles.projectHeader} id={hintId}>
						<FolderIcon />
						{current.name}
					</h4>
					{current.rules.length === 0 ? (
						<Text>{t("noKeys")}</Text>
					) : (
						<table className={styles.keys} aria-label={t("projectKeys", current.name)}>
							<thead>
								<tr>
									<th scope="col">{t("keyAndHosts")}</th>
									<th scope="col">{t("keyActions")}</th>
								</tr>
							</thead>
							<tbody>
								{current.rules.map((rule) => {
									return (
										<tr key={rule.name}>
											<th scope="row">
												<code>{rule.name}</code>
												{rule.hosts.map((host) => (
													<span key={host}>{host}</span>
												))}
											</th>
											<td>
												<div className={styles.keyActions}>
													<Button
														hierarchy="tertiary"
														density="compact"
														iconStart={<EditIcon />}
														aria-label={`${t("editSecret")} ${rule.name}`}
														disabled={busy}
														onClick={() =>
															edit([...rows, { ...draft(rule.name, "", rule), original: true }])
														}
													>
														{t("editSecret")}
													</Button>
													<Button
														hierarchy="tertiary"
														density="compact"
														semantic="negative"
														iconStart={<DeleteIcon />}
														aria-label={`${t("removeSecret")} ${rule.name}`}
														disabled={busy}
														onClick={() =>
															edit([...rows, { ...draft(rule.name, "", rule), remove: true }])
														}
													>
														{t("removeSecret")}
													</Button>
												</div>
											</td>
										</tr>
									);
								})}
							</tbody>
						</table>
					)}

					{controls}
					{!open && notice && <Text>{notice}</Text>}
				</section>
			)}
			<Modal.Root
				open={open}
				onOpenChange={(next) => {
					if (!next) close();
				}}
			>
				<Modal.Portal>
					<Modal.Backdrop />
					<Modal.Viewport>
						<Modal.Popup className={styles.surface}>
							<Modal.Title>{title}</Modal.Title>
							{current && (
								<Modal.Description>
									{current.name}
									{first?.remove && ` · ${first.rule.name}`}
								</Modal.Description>
							)}
							<Modal.Body>
								<Stack gap="small" align="stretch">
									{!current && (
										<>
											<div className={styles.projectName}>
												<span>pi-</span>
												<Input
													aria-label={t("project")}
													placeholder={t("projectExample")}
													disabled={busy}
													value={slug}
													onValueChange={setSlug}
												/>
											</div>
											<span className={styles.projectHint}>
												{t(duplicate ? "projectExists" : "createProjectHint")}
											</span>
										</>
									)}

									{!current && controls}
									{rows.map((row, index) => {
										const update = (patch: Partial<Draft>) =>
											edit(rows.map((r, i) => (i === index ? { ...row, ...patch } : r)));
										return (
											<KeyPolicy
												key={String(index)}
												{...{ row, index, busy, current, hintId, update }}
												multiple={rows.length > 1}
											/>
										);
									})}
									{!duplicate && selected.length > 0 && !valid && <Text>{t("projectValidation")}</Text>}
									{existing && (
										<label>
											<input
												type="checkbox"
												disabled={busy}
												checked={confirmed}
												onChange={(e) => confirm(e.target.checked)}
											/>{" "}
											{t("confirmChanges", String(current?.boxCount ?? 0))}
										</label>
									)}

									{notice && <Text>{notice}</Text>}
									<ErrorLine text={action.error} />
								</Stack>
							</Modal.Body>
							<Modal.Actions>
								<Button hierarchy="secondary" disabled={busy} onClick={close}>
									{t("cancel")}
								</Button>
								<Button
									hierarchy="primary"
									semantic={first?.remove ? "negative" : "neutral"}
									pending={action.pending}
									disabled={busy || !valid || (!!existing && !confirmed)}
									onClick={() =>
										action.run(async (ctx) => {
											const result = await manage.publish(
												{ project, org, endpoint, create: !existing, changes: edits },
												ctx,
											);
											props.saved(result);
											if (current) {
												edit([]);
												setNotice(t("published", project));
											}
										})
									}
								>
									{current ? t("publish", String(selected.length)) : t("createProject")}
								</Button>
							</Modal.Actions>
						</Modal.Popup>
					</Modal.Viewport>
				</Modal.Portal>
			</Modal.Root>
		</>
	);
}

function KeyPolicy({
	row,
	index,
	busy,
	current,
	hintId,
	update,
	multiple,
}: {
	row: Draft;
	index: number;
	busy: boolean;
	current: ProxyEnvironment | undefined;
	hintId: string;
	update: (patch: Partial<Draft>) => void;
	multiple: boolean;
}) {
	const { t } = useMessages(messages);
	const valueLabel = t(row.original ? "editValue" : "secretValue");
	return (
		<fieldset disabled={busy} className={styles.policy}>
			{(row.imported || multiple) && (
				<label>
					<input type="checkbox" checked={row.selected} onChange={(e) => update({ selected: e.target.checked })} />{" "}
					{row.remove
						? t("removeSecret")
						: current?.rules.some((r) => r.name === row.rule.name)
							? t("editSecret")
							: t("addSecret")}{" "}
					{(row.source || row.rule.name) && ` · ${row.source ?? row.rule.name}`}
				</label>
			)}
			{row.selected && !row.remove && (
				<Stack gap="small" align="stretch">
					{row.source ? (
						<Text>
							{[
								row.hosts,
								row.rule.auth,
								row.rule.mode === "automatic" ? t("automatic") : row.rule.mode,
								row.methods,
								row.paths,
							]
								.filter(Boolean)
								.join(" · ")}
						</Text>
					) : (
						<>
							<label htmlFor={`${hintId}-${index}-variable`}>
								{t("variable")}
								<Input
									id={`${hintId}-${index}-variable`}
									aria-label={t("variable")}
									placeholder="OPENAI_API_KEY"
									disabled={row.original}
									value={row.rule.name}
									onValueChange={(name) =>
										update(row.custom ? { rule: { ...row.rule, name } } : draft(name, row.value))
									}
								/>
							</label>
							<label htmlFor={`${hintId}-${index}-secretValue`}>
								{valueLabel}
								<Input
									id={`${hintId}-${index}-secretValue`}
									type="password"
									autoComplete="new-password"
									aria-label={valueLabel}
									placeholder={t("secretValue")}
									value={row.value}
									onValueChange={(value) => update({ value })}
								/>
							</label>
							<div>
								{t("hosts")}
								<Input
									aria-label={t("hosts")}
									placeholder="api.example.com"
									value={row.hosts}
									onValueChange={(hosts) => update({ hosts, custom: true })}
								/>
							</div>
							<label>
								{t("authHeader")}
								<select
									aria-label={t("authHeader")}
									className={styles.select}
									value={row.rule.auth}
									onChange={(e) =>
										update({
											custom: true,
											rule: {
												...row.rule,
												auth: e.target.value === "bearer" ? "bearer" : "x-api-key",
											},
										})
									}
								>
									<option value="bearer">Authorization: Bearer</option>
									<option value="x-api-key">x-api-key</option>
								</select>
							</label>
							<div className={styles.secretAccess}>
								<label>
									<input
										type="checkbox"
										aria-description={t("automaticHint")}
										checked={row.rule.mode === "automatic"}
										onChange={(e) =>
											update({
												rule: {
													...row.rule,
													mode: e.target.checked ? "automatic" : "reference",
												},
												custom: true,
											})
										}
									/>{" "}
									{t("automatic")}
								</label>
								<SecretHelp label={t("automaticHelp")} hint={t("automaticHint")} />
							</div>
							{row.rule.mode === "automatic" && <Text>{t("automaticWarning")}</Text>}
							<details open={row.rule.mode === "automatic" || !!row.methods || !!row.paths}>
								<summary>{t("restrictions")}</summary>
								<label htmlFor={`${hintId}-${index}-methods`}>
									{t("methods")}
									<Input
										id={`${hintId}-${index}-methods`}
										aria-label={t("methods")}
										placeholder="GET, POST"
										value={row.methods}
										onValueChange={(methods) => update({ methods: methods.toUpperCase(), custom: true })}
									/>
								</label>
								<label htmlFor={`${hintId}-${index}-paths`}>
									{t("paths")}
									<Input
										id={`${hintId}-${index}-paths`}
										aria-label={t("paths")}
										placeholder="/v1/messages"
										value={row.paths}
										onValueChange={(paths) => update({ paths, custom: true })}
									/>
								</label>
							</details>
						</>
					)}
				</Stack>
			)}
		</fieldset>
	);
}

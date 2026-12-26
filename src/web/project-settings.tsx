// Settings part for `CubicleProject`: how a Box-per-chat project makes its chats' Boxes, and its snapshot's status.
// Not the Environments page in `projects.tsx`. Each row saves on its own; a text field saves when left or on Enter.

import { Input, Notice, TextArea } from "@earendil-works/elanor-react";
import {
	ActionRow,
	ErrorLine,
	PickRow,
	RowHeading,
	RowList,
	RowNote,
	SwitchRow,
	type ThingSettingsProps,
	useAction,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { Fragment, useEffect, useState } from "react";
import {
	type BaseImage,
	type BoxSize,
	type CubicleProject,
	EGRESS_HOST_PATTERN,
	type PluginHosts,
	type ProjectChange,
	type ProjectVariable,
	type SnapshotQuota,
} from "../contract.ts";
import { messages } from "../messages.ts";
import { DEFAULT_EGRESS_HOSTS } from "../shared/egress.ts";
import { useBoxOptions } from "./box-components.tsx";
import styles from "./cubicle.module.css";
import { SlotsLine } from "./snapshots.tsx";

/** What the part reads: its registration's `read` (`web.tsx`). */
export const PROJECT_READ = ["settings"] as const;

/** The project's rows: controls for Edit, unless shown read only; values for a reader. */
export function ProjectSettingsPart({
	held,
	readOnly,
}: ThingSettingsProps<typeof CubicleProject, typeof PROJECT_READ>) {
	const { t } = useMessages(messages);
	const reader = held.can.read;
	// Through the project, so a person who can't manage the account still sees Cubicle's names.
	const options = useBoxOptions(reader);
	const { settings } = held.data;
	const { phase, log } = settings.build;
	const building = !["idle", "ready", "setupFailed", "failed"].includes(phase);
	const edit = readOnly ? undefined : held.can.edit;
	const action = useAction(held);
	const save = edit && ((change: ProjectChange) => void action.overlap((ctx) => edit.change(change, ctx)));
	// Whether the last Check branch found the commit the last build cloned.
	const [unmoved, setUnmoved] = useState(false);
	// Reads the snapshot slots, and other plugins' hosts too.
	const quota = useAction();
	const readQuota = quota.overlap;
	const [slots, setSlots] = useState<SnapshotQuota>();
	// Read on open and again when a build ends, which takes a slot and frees one.
	useEffect(() => {
		if (!reader || building) {
			return;
		}

		void readQuota((ctx) => reader.snapshotQuota({}, ctx)).then(
			(read) => read.kind === "done" && setSlots(read.value),
		);
	}, [readQuota, reader, building]);
	const [pluginHosts, setPluginHosts] = useState<PluginHosts>([]);
	useEffect(() => {
		if (reader) {
			void readQuota((ctx) => reader.pluginHosts({}, ctx)).then(
				(read) => read.kind === "done" && setPluginHosts(read.value),
			);
		}
	}, [readQuota, reader]);
	// A snapshot deleted at Cubicle is gone from its list, though this Pi still names it.
	const missing = !building && settings.snapshot !== "" && slots?.holders.every(({ id }) => id !== settings.snapshot);
	const recorded = building || phase === "setupFailed" || !settings.snapshot ? t(`build_${phase}`) : t("build_ready");

	return (
		<div className={styles.surface} data-cubicle-project-settings>
			<RowList>
				<SwitchRow
					label={t("perChat")}
					description={t("perChatHint")}
					checked={settings.perChat}
					onChange={save && ((perChat) => save({ perChat }))}
				/>
				<TextSetting
					label={t("repoLabel")}
					placeholder={t("repoPlaceholder")}
					value={settings.repo}
					onSave={save && ((repo) => save({ repo }))}
				/>
				<TextSetting
					label={t("branchLabel")}
					placeholder={t("branchPlaceholder")}
					value={settings.branch}
					onSave={save && ((branch) => save({ branch }))}
				/>
				<PickRow<BoxSize>
					label={t("sizeLabel")}
					options={options.sizes}
					value={settings.size}
					onPick={save && ((size) => save({ size }))}
				/>
				<PickRow<BaseImage>
					label={t("baseImageLabel")}
					options={options.images}
					value={settings.image}
					onPick={save && ((image) => save({ image }))}
				/>
			</RowList>
			<RowHeading>{t("githubHeading")}</RowHeading>
			<RowList>
				<TextSetting
					label={t("githubAppId")}
					placeholder="123456"
					value={settings.githubAppId}
					onSave={save && ((githubAppId) => save({ githubAppId }))}
				/>
				<TextSetting
					label={t("githubInstallation")}
					placeholder="12345678"
					value={settings.githubInstallation}
					onSave={save && ((githubInstallation) => save({ githubInstallation }))}
				/>
				{edit && (
					<TextSetting
						label={t("githubKey")}
						placeholder={t(settings.githubKey ? "githubKeySaved" : "githubKeyPlaceholder")}
						value=""
						secret
						onSave={(privateKey) => void action.overlap((ctx) => edit.setGithubKey({ privateKey }, ctx))}
					/>
				)}
			</RowList>
			<RowHeading>{t("variablesHeading")}</RowHeading>
			<VariablesSetting variables={settings.variables} onSave={save && ((variables) => save({ variables }))} />
			<RowHeading>{t("allowListHeading")}</RowHeading>
			<AllowListSetting
				egress={settings.egress}
				pluginHosts={pluginHosts}
				onSave={save && ((egress) => save({ egress }))}
			/>
			<RowHeading>{t("projectSnapshotHeading")}</RowHeading>
			<RowList>
				<ValueRow
					label={t("projectSnapshotStatus")}
					description={t("projectSnapshotHint")}
					value={missing ? t("snapshotMissing") : recorded}
				/>
				{edit && (
					<ActionRow
						label={t(missing ? "rebuildSnapshot" : "buildSnapshot")}
						disabled={building || !settings.repo}
						onChoose={() => void action.overlap((ctx) => edit.build({}, ctx))}
					/>
				)}
				{edit && (
					<ActionRow
						label={t("checkBranch")}
						disabled={building || !settings.repo}
						onChoose={() =>
							void action.overlap(async (ctx) => setUnmoved(!(await edit.checkBranch({}, ctx)).moved))
						}
					/>
				)}
				{unmoved && !building && <RowNote>{t("branchUnmoved")}</RowNote>}
			</RowList>
			{phase === "setupFailed" && (
				<>
					<RowNote>{t(settings.snapshot ? "setupFailedKept" : "setupFailedNone")}</RowNote>
					<h4>{t("setupLog")}</h4>
					<pre className={styles.serviceLogs}>{log}</pre>
				</>
			)}
			{slots && (
				<>
					<RowHeading>{t("quotaHeading")}</RowHeading>
					<RowList>
						<SlotsLine slots={slots} />
						{slots.holders.map(({ id, name, box, project }) => (
							<ValueRow
								key={id}
								label={id === settings.snapshot ? t("thisProjectSnapshot") : name}
								value={project ? t("projectSnapshot") : t("snapshotFromBox", box)}
							/>
						))}
					</RowList>
				</>
			)}
			<ErrorLine text={action.error ?? quota.error ?? (phase === "failed" ? log : undefined)} />
		</div>
	);
}

/** The variables as NAME=value lines, saved when left once every line is one. Without `onSave`, a row each. */
function VariablesSetting({
	variables,
	onSave,
}: {
	variables: readonly ProjectVariable[];
	onSave: ((variables: ProjectVariable[]) => void) | undefined;
}) {
	const { t } = useMessages(messages);
	const saved = variables.map(({ name, value }) => `${name}=${value}`).join("\n");
	// What the person typed and hasn't saved yet, and its first line that isn't NAME=value.
	const [draft, setDraft] = useState<string>();
	const [badLine, setBadLine] = useState<string>();

	if (onSave === undefined) {
		return (
			<RowList>
				{variables.map(({ name, value }) => (
					<ValueRow key={name} label={name} value={value} />
				))}
			</RowList>
		);
	}

	const commit = () => {
		if (draft === undefined) {
			return;
		}

		const lines = draft.split("\n").flatMap((line) => (line.trim() === "" ? [] : [line.trim()]));
		const bad = lines.find((line) => !/^[A-Za-z_]\w*=/.test(line));
		setBadLine(bad);

		if (bad !== undefined) {
			return;
		}

		setDraft(undefined);

		if (draft !== saved) {
			onSave(
				lines.map((line) => ({ name: line.slice(0, line.indexOf("=")), value: line.slice(line.indexOf("=") + 1) })),
			);
		}
	};

	return (
		<>
			<RowNote>{t("variablesHint")}</RowNote>
			<TextArea
				aria-label={t("variablesHeading")}
				monospace
				rows={4}
				placeholder="NODE_ENV=development"
				value={draft ?? saved}
				onValueChange={setDraft}
				onBlur={commit}
			/>
			<ErrorLine text={badLine === undefined ? undefined : t("variablesInvalid", badLine)} />
		</>
	);
}

const egressHost = new RegExp(EGRESS_HOST_PATTERN);

/** The allow-list under a banner saying nothing enforces it: the defaults, other plugins' hosts under each title, then
 * the person's hosts, one per line, saved when left once every line is a host name. Without `onSave`, the person's hosts
 * as a list. */
function AllowListSetting({
	egress,
	pluginHosts,
	onSave,
}: {
	egress: readonly string[];
	pluginHosts: PluginHosts;
	onSave: ((egress: string[]) => void) | undefined;
}) {
	const { t } = useMessages(messages);
	const saved = egress.join("\n");
	// What the person typed and hasn't saved yet, and its first line that isn't a host name.
	const [draft, setDraft] = useState<string>();
	const [badLine, setBadLine] = useState<string>();

	const commit = () => {
		if (draft === undefined || onSave === undefined) {
			return;
		}

		const lines = draft.split("\n").flatMap((line) => (line.trim() === "" ? [] : [line.trim()]));
		const bad = lines.find((line) => !egressHost.test(line));
		setBadLine(bad);

		if (bad !== undefined) {
			return;
		}

		setDraft(undefined);

		if (draft !== saved) {
			onSave([...new Set(lines)]);
		}
	};

	return (
		<>
			<Notice.Root semantic="warning" live={false}>
				<Notice.Icon />
				<Notice.Title>{t("allowListNotEnforced")}</Notice.Title>
			</Notice.Root>
			<h4>{t("allowListDefaults")}</h4>
			<ul className={styles.hostList} aria-label={t("allowListDefaults")}>
				{DEFAULT_EGRESS_HOSTS.map((host) => (
					<li key={host}>{host}</li>
				))}
			</ul>
			{pluginHosts.map(({ title, hosts }) => (
				<Fragment key={title}>
					<h4>{t("allowListFromPlugin", title)}</h4>
					<ul className={styles.hostList} aria-label={t("allowListFromPlugin", title)}>
						{hosts.map((host) => (
							<li key={host}>{host}</li>
						))}
					</ul>
				</Fragment>
			))}
			<h4>{t("allowListAdded")}</h4>
			{onSave === undefined ? (
				<ul className={styles.hostList} aria-label={t("allowListAdded")}>
					{egress.map((host) => (
						<li key={host}>{host}</li>
					))}
				</ul>
			) : (
				<>
					<RowNote>{t("allowListAddedHint")}</RowNote>
					<TextArea
						aria-label={t("allowListAdded")}
						monospace
						rows={3}
						placeholder="api.example.com"
						value={draft ?? saved}
						onValueChange={setDraft}
						onBlur={commit}
					/>
					<ErrorLine text={badLine === undefined ? undefined : t("allowListInvalid", badLine)} />
				</>
			)}
		</>
	);
}

/** A text setting's field, saved when left or on Enter if changed; Escape takes the edit back. Without `onSave`, only its value. */
function TextSetting({
	label,
	placeholder,
	value,
	secret,
	onSave,
}: {
	label: string;
	placeholder: string;
	value: string;
	/** Hides what is typed, as for a key. */
	secret?: boolean;
	onSave: ((value: string) => void) | undefined;
}) {
	const { t } = useMessages(messages);
	// What the person typed and hasn't left yet; none: the field shows the saved value.
	const [draft, setDraft] = useState<string>();

	if (onSave === undefined) {
		return <ValueRow label={label} value={value || t("notSet")} />;
	}

	const commit = () => {
		const typed = draft?.trim();
		setDraft(undefined);

		if (typed !== undefined && typed !== value) {
			onSave(typed);
		}
	};

	return (
		<ValueRow
			label={label}
			control={
				<Input
					aria-label={label}
					autoComplete="off"
					type={secret ? "password" : "text"}
					placeholder={placeholder}
					value={draft ?? value}
					onValueChange={setDraft}
					onBlur={commit}
					onKeyDown={(event) => {
						if (event.key === "Enter") {
							commit();
						}

						if (event.key === "Escape") {
							setDraft(undefined);
						}
					}}
				/>
			}
		/>
	);
}

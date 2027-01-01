import { Button, Stack, Text } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { ErrorLine, useAction, useMessages, useThing, useThings } from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useState } from "react";
import { CubicleAccount, type CubicleAccountId, type ProxyEnvironment } from "../contract.ts";
import { messages } from "../messages.ts";
import styles from "./cubicle.module.css";

type Selection = { value: string; disabled: boolean; onChange: (name: string) => void };

export function useAccountManager(workspace: WorkspaceId) {
	const accounts = useThings(workspace, { kind: CubicleAccount });
	const id =
		accounts.kind === "ready"
			? accounts.rows.find((row) => row.available && row.letIn && !row.hidden)?.thing
			: undefined;
	const hold = useThing(CubicleAccount, workspace, id as CubicleAccountId | undefined, []);
	return hold.kind === "ready" ? hold.held.can.manage : undefined;
}
export function EnvironmentPicker({
	workspace,
	children,
	...props
}: Selection & { workspace: WorkspaceId; children?: ReactNode }) {
	const { t } = useMessages(messages);
	const manage = useAccountManager(workspace);
	const listing = useAction(manage);
	const [items, setItems] = useState<readonly ProxyEnvironment[]>();
	const retained =
		props.value && !items?.some((item) => item.name === props.value && item.rules.length && !item.directSecrets) ? (
			<Text>{props.value}</Text>
		) : null;
	if (!manage)
		return (
			<>
				{retained}
				{children}
			</>
		);
	return (
		<Stack align="stretch" gap="small">
			{retained}
			<div className={styles.environmentActions}>
				<Button
					className={styles.linkAction}
					hierarchy="tertiary"
					disabled={props.disabled}
					pending={listing.pending}
					onClick={() => listing.run(async (ctx) => setItems(await manage.listEnvironments({}, ctx)))}
				>
					{t("browseEnvironments")}
				</Button>
				{children}
			</div>
			<ErrorLine text={listing.error} />
			{items && <EnvironmentOptions {...props} items={items} />}
		</Stack>
	);
}

function EnvironmentOptions({ items, value, disabled, onChange }: Selection & { items: readonly ProxyEnvironment[] }) {
	const { t } = useMessages(messages);
	const eligible = items.filter((item) => item.rules.length && !item.directSecrets);
	const current = eligible.find((item) => item.name === value);
	if (!eligible.length) return <Text>{t("noProxy")}</Text>;
	return (
		<Stack align="stretch" gap="small">
			<select
				aria-label={t("proxyHeading")}
				className={styles.select}
				disabled={disabled}
				value={current?.name ?? ""}
				onChange={(event) => onChange(event.currentTarget.value)}
			>
				<option value="">{t("noEnvironment")}</option>
				{eligible.map((item) => (
					<option key={item.name} value={item.name}>
						{item.name}
					</option>
				))}
			</select>
			{current && (
				<div className={styles.policy}>
					{current.rules.map((rule) => (
						<div key={rule.name}>
							<code>{rule.name}</code> · {rule.mode === "automatic" ? t("automatic") : rule.mode} ·{" "}
							{rule.auth === "bearer" ? "Authorization: Bearer" : "x-api-key"}
							<div>
								{rule.hosts.join(", ")} · {rule.methods.join(", ") || t("anyMethod")} ·{" "}
								{rule.paths.join(", ") || t("anyPath")}
							</div>
						</div>
					))}
					{current.rules.some((rule) => rule.mode === "reference") && <Text>{t("proxyHint")}</Text>}
					{current.rules.some((rule) => rule.mode === "automatic") && <Text>{t("automaticWarning")}</Text>}
					<Text>{t("launcherHint")}</Text>
					{current.plainVariables > 0 && <Text>{t("plainCount", String(current.plainVariables))}</Text>}
				</div>
			)}
		</Stack>
	);
}

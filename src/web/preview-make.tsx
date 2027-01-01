import { Field, IconButton, Input, Stack } from "@earendil-works/elanor-react";
import {
	type MakeProps,
	type MakeState,
	RefreshIcon,
	useAction,
	useMakeState,
	useMessages,
	useThing,
	useThings,
} from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useState } from "react";
import { CubicleBox, type CubicleBoxId, type CubiclePreviewInput } from "../contract.ts";
import { messages } from "../messages.ts";
import styles from "./cubicle.module.css";

export function PreviewMake({
	workspace,
	blocked,
	onState,
	prefill,
	preferred,
	launcher,
}: MakeProps<CubiclePreviewInput> & { preferred?: string | undefined; launcher?: boolean }) {
	const { t } = useMessages(messages);
	const list = useThings(workspace, { kind: CubicleBox });
	const boxes = list.kind === "ready" ? list.rows.filter((row) => row.available && !row.hidden && row.letIn) : [];
	const [selected, setSelected] = useState<string | undefined>(prefill?.box);
	const box = selected ?? boxes.find((row) => row.thing === preferred)?.thing ?? boxes[0]?.thing;
	const available = boxes.some((row) => row.thing === box);
	return (
		<Stack align="stretch" gap="small">
			<Field.Root>
				<Field.Label>{t("boxTitle")}</Field.Label>
				<select
					className={styles.select}
					disabled={blocked}
					value={box ?? ""}
					onChange={(event) => setSelected(event.target.value)}
				>
					{boxes.map((row) => (
						<option key={row.thing} value={row.thing}>
							{row.name}
						</option>
					))}
				</select>
			</Field.Root>
			<PortPicker
				key={box}
				workspace={workspace}
				box={available ? (box as CubicleBoxId) : undefined}
				loading={list.kind === "loading"}
				initial={prefill?.port}
				blocked={blocked}
				onState={onState}
			/>
			{!launcher && <span className={styles.portHint}>{t("previewRotateHint")}</span>}
		</Stack>
	);
}

function PortPicker({
	workspace,
	box,
	blocked,
	loading,
	initial,
	onState,
}: MakeProps<CubiclePreviewInput> & { box: CubicleBoxId | undefined; loading: boolean; initial: number | undefined }) {
	const { t } = useMessages(messages);
	const hold = useThing(CubicleBox, workspace, box, []);
	const access = hold.kind === "ready" ? hold.held.can.ports : undefined;
	const { run, pending, error } = useAction(access);
	const [found, setFound] = useState<readonly number[] | null>();
	const [choice, setChoice] = useState<string>();
	const [manual, setManual] = useState(String(initial ?? ""));
	const refresh = useCallback(() => {
		if (!access) return;
		void run(async (ctx) => setFound(await access.listeningPorts({}, ctx)));
	}, [access, run]);
	useEffect(() => refresh(), [refresh]);
	const ports = error || !access ? [] : (found ?? []);
	const checking = !!box && (hold.kind === "loading" || (access && found === undefined && !error));
	const suggested = initial ?? (ports.includes(3000) ? 3000 : ports.length === 1 ? ports[0] : undefined);
	const value = choice ?? (suggested === undefined ? "" : String(suggested));
	const custom =
		choice === "manual" || (!checking && (!ports.length || (value !== "" && !ports.includes(Number(value)))));
	const portText = custom ? manual : value;
	useMakeState(onState, (): MakeState<CubiclePreviewInput> => {
		if (loading) return { kind: "waiting" };
		if (!box) return { kind: "missing", line: t("previewBoxRequired") };
		if (!portText) return { kind: "waiting" };
		const port = Number(portText);
		if (!/^\d+$/.test(portText) || port < 1 || port > 65535)
			return { kind: "missing", line: t("previewPortRequired") };
		return { kind: "ready", name: `${t("browser")} :${port}`, input: { box, port } };
	}, [box, portText, t, loading]);

	const hint = checking
		? t("loadingPorts")
		: error
			? t("unavailablePorts")
			: found === null
				? t("pausedPorts")
				: found?.length === 0
					? t("noPorts")
					: undefined;
	return (
		<Field.Root>
			<Field.Label>{t("previewPort")}</Field.Label>
			<div className={styles.portPicker}>
				{ports.length > 0 && (
					<select
						className={styles.select}
						aria-label={t("previewPort")}
						disabled={blocked}
						value={custom ? "manual" : value}
						onChange={(event) => setChoice(event.target.value)}
					>
						{!value && (
							<option value="" disabled>
								{t("choosePort")}
							</option>
						)}
						{ports.map((port) => (
							<option key={port} value={port}>
								{port}
							</option>
						))}
						<option value="manual">{t("manualPort")}</option>
					</select>
				)}
				{custom && (
					<Input
						aria-label={t("manualPort")}
						placeholder="3000"
						inputMode="numeric"
						disabled={blocked || !box}
						value={manual}
						onValueChange={(text) => {
							setChoice("manual");
							setManual(text);
						}}
					/>
				)}
				{checking && <span className={styles.portHint}>{hint}</span>}
				{access && (
					<IconButton
						type="button"
						hierarchy="tertiary"
						aria-label={t("refreshPorts")}
						title={t("refreshPorts")}
						disabled={blocked || pending}
						onClick={refresh}
					>
						<RefreshIcon />
					</IconButton>
				)}
			</div>
			{!checking && hint && <Field.Description>{hint}</Field.Description>}
		</Field.Root>
	);
}

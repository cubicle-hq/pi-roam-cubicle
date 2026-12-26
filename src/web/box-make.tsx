// Make form for `CubicleBox`: create a new Box on Cubicle.

import { Button, Input, Modal } from "@earendil-works/elanor-react";
import { idOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	AddIcon,
	ErrorLine,
	type MakeProps,
	type MakeState,
	useAction,
	useMakeState,
	useMessages,
	useWatch,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useId, useRef, useState } from "react";
import { type BaseImage, type BoxSize, CubicleBox, type CubicleBoxInput } from "../contract.ts";
import { messages } from "../messages.ts";
import { BoxOptionRows, defaultImageId, useBoxOptions } from "./box-components.tsx";
import styles from "./cubicle.module.css";
import { CubicleLogo } from "./cubicle-logo.tsx";
import { EnvironmentPicker, useAccountManager } from "./environment-picker.tsx";
import type { Target } from "./thread-location.tsx";

export function BoxMake({
	workspace,
	onState,
	blocked,
	initialName = "",
}: MakeProps<CubicleBoxInput> & { initialName?: string }) {
	const { t } = useMessages(messages);
	const manage = useAccountManager(workspace);
	const options = useBoxOptions(manage);
	const defaultSize = useWatch(manage?.defaultSize);
	const storedImage = useWatch(manage?.defaultBaseImage);
	const defaultImage = storedImage === "" ? defaultImageId : storedImage;
	const [boxName, setBoxName] = useState(initialName);
	const [size, setSize] = useState<BoxSize | "">("");
	const [baseImage, setBaseImage] = useState<BaseImage>("");
	const [pauseOnIdle, setPauseOnIdle] = useState("");
	const [proxyOnly, setProxyOnly] = useState(false);
	const [environment, setEnvironment] = useState("");

	useMakeState(onState, (): MakeState<CubicleBoxInput> => {
		const idleTrim = pauseOnIdle.trim();
		const idleNum = idleTrim === "" ? undefined : Number(idleTrim);
		const trimmedName = boxName.trim();
		if (idleNum !== undefined && (!Number.isInteger(idleNum) || idleNum < 60)) {
			return { kind: "missing", line: t("idleInvalid"), name: trimmedName };
		}
		const trimmedEnv = environment.trim();
		return {
			kind: "ready",
			name: trimmedName,
			input: {
				mode: "create",
				...(trimmedName === "" ? {} : { boxName: trimmedName }),
				...(size === "" ? {} : { size }),
				...(baseImage === "" ? {} : { baseImage }),
				...(idleNum === undefined ? {} : { pauseOnIdleSeconds: idleNum }),
				...(trimmedEnv === "" ? {} : { environment: trimmedEnv, ...(proxyOnly ? { proxyOnly: true } : {}) }),
			},
		};
	}, [boxName, size, baseImage, pauseOnIdle, environment, proxyOnly, t]);

	const id = useId();
	const [manual, setManual] = useState(false);
	return (
		<div className={styles.surface} data-cubicle-box-make="">
			<table className={styles.settingsTable} aria-label={t("boxTitle")}>
				<tbody>
					<tr>
						<th scope="row">
							<label htmlFor={`${id}-name`}>{t("boxNameLabel")}</label>
						</th>
						<td>
							<Input
								id={`${id}-name`}
								autoComplete="off"
								data-cubicle-box-name
								disabled={blocked}
								onValueChange={setBoxName}
								placeholder={t("boxNameHint")}
								value={boxName}
							/>
						</td>
					</tr>
					<BoxOptionRows
						options={options}
						inherit={defaultSize === undefined || defaultImage === undefined}
						size={size || defaultSize || ""}
						image={baseImage || defaultImage || ""}
						disabled={blocked}
						onSize={(value) => setSize(value === defaultSize ? "" : value)}
						onImage={(value) => setBaseImage(value === defaultImage ? "" : value)}
					/>
					<tr>
						<th scope="row">
							<label htmlFor={`${id}-idle`}>{t("pauseOnIdleLabel")}</label>
						</th>
						<td>
							<Input
								id={`${id}-idle`}
								aria-describedby={`${id}-idle-hint`}
								autoComplete="off"
								data-cubicle-box-idle
								disabled={blocked}
								inputMode="numeric"
								onValueChange={setPauseOnIdle}
								placeholder={t("idleOff")}
								value={pauseOnIdle}
							/>
							<div id={`${id}-idle-hint`} className={styles.makeHint}>
								{t("pauseOnIdleHint")}
							</div>
						</td>
					</tr>
					<tr>
						<th scope="row">{t("boxEnvironment")}</th>
						<td>
							<EnvironmentPicker
								workspace={workspace}
								disabled={blocked}
								value={proxyOnly ? environment : ""}
								onChange={(name) => {
									setEnvironment(name);
									setProxyOnly(!!name);
									setManual(false);
								}}
							>
								{!proxyOnly && !manual && (
									<Button
										hierarchy="tertiary"
										className={styles.linkAction}
										disabled={blocked}
										onClick={() => setManual(true)}
									>
										{t("manualEnvironment")}
									</Button>
								)}
							</EnvironmentPicker>
							{manual && !proxyOnly && (
								<>
									<Input
										aria-label={t("environmentLabel")}
										aria-describedby={`${id}-warning`}
										autoComplete="off"
										data-cubicle-box-env
										disabled={blocked}
										onValueChange={setEnvironment}
										value={environment}
									/>
									<div id={`${id}-warning`} className={styles.makeHint}>
										{t("directHint")}
									</div>
								</>
							)}
						</td>
					</tr>
				</tbody>
			</table>
		</div>
	);
}

const MAKES = ["makes"] as const;

export function CreateBoxDialog({
	choose,
	workspace,
	initialName,
	close,
}: {
	workspace: WorkspaceId;
	initialName: string;
	choose?: ((target: Target) => void) | undefined;
	close: () => void;
}) {
	const { t } = useMessages(messages);
	const dialog = useRef<HTMLDivElement>(null);
	const root = useWorkspace(workspace, MAKES);
	const held = root.kind === "ready" ? root.held : undefined;
	const make = held?.can.make;
	const action = useAction(held);
	const [state, setState] = useState<MakeState<CubicleBoxInput>>({ kind: "waiting" });
	const blocked = action.pending || !make || !held?.data.makes.includes(CubicleBox.name);
	function create() {
		if (blocked || !make || state.kind !== "ready") return;
		void action.run(async (ctx) => {
			const result = await make.makeThing(
				{ kind: CubicleBox.name, name: state.name?.trim() || t("boxTitle"), input: state.input },
				ctx,
			);
			close();
			const machine = idOf(CubicleBox, { thing: result.thing, kind: CubicleBox.name });
			if (machine) choose?.({ machine, name: state.name?.trim() || t("boxTitle") });
		});
	}
	return (
		<Modal.Root
			open
			onOpenChange={(open) => {
				if (!open && !action.pending) close();
			}}
		>
			<Modal.Portal>
				<Modal.Backdrop />
				<Modal.Viewport>
					<Modal.Popup
						ref={dialog}
						initialFocus={dialog}
						tabIndex={-1}
						className={`${styles.surface} ${styles.createDialog}`}
					>
						<Modal.Title className={styles.createTitle}>
							<CubicleLogo />
							{t("createBoxTitle")}
						</Modal.Title>
						<Modal.Body>
							<BoxMake workspace={workspace} initialName={initialName} onState={setState} blocked={blocked} />
							<ErrorLine text={action.error ?? (state.kind === "missing" ? state.line : undefined)} />
						</Modal.Body>
						<Modal.Actions className={styles.createActions}>
							<Button hierarchy="tertiary" disabled={action.pending} onClick={close}>
								{t("cancel")}
							</Button>
							<Button
								iconStart={<AddIcon />}
								pending={action.pending}
								disabled={blocked || state.kind !== "ready"}
								onClick={create}
							>
								{t("createBox")}
							</Button>
						</Modal.Actions>
					</Modal.Popup>
				</Modal.Viewport>
			</Modal.Portal>
		</Modal.Root>
	);
}

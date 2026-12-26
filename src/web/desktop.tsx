import { Button, IconButton } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, idOf, type SessionId } from "@earendil-works/pi-roam/v1";
import {
	ComputerIcon,
	ErrorLine,
	OpenInNewIcon,
	plugin,
	RefreshIcon,
	StopCircleIcon,
	useAction,
	useMessages,
	useThing,
	useThings,
} from "@earendil-works/pi-roam/v1/web";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import noVNC from "@novnc/novnc/lib/rfb.js";
import { useEffect, useRef, useState } from "react";
import { CubicleBox, type CubicleBoxId, type DesktopInfo } from "../contract.ts";
import { messages } from "../messages.ts";
import { desktopEligible } from "../shared/desktop.ts";
import { BoxBadge } from "./box-badge.tsx";
import { Status } from "./box-components.tsx";
import styles from "./cubicle.module.css";

// noVNC 1.5 ships CommonJS. Node and the web bundler unwrap its default differently.
const RFB = typeof noVNC === "function" ? noVNC : noVNC.default;

export const DesktopPart = plugin("cubicle.boxes").sidePart<undefined>("desktop");

export function DesktopPane({ session, conversation }: SidePartProps<undefined>) {
	const { t } = useMessages(messages);
	const where = useConversationLocation(session, conversation);
	const boxes = useThings(session, { kind: CubicleBox });
	if (where.kind === "loading" || boxes.kind === "loading")
		return <div className={styles.desktopNotice}>{t("loadingBoxes")}</div>;
	const row =
		boxes.kind === "ready" && where.kind === "ready"
			? boxes.rows.find(
					(item) => item.thing === where.chosen?.machine && item.available && item.letIn && !item.hidden,
				)
			: undefined;
	const box = row && idOf(CubicleBox, row);
	return box ? (
		<DesktopViewer key={box} session={session} box={box} />
	) : (
		<div className={styles.desktopNotice}>{t("desktopUnavailable")}</div>
	);
}

export function DesktopViewer({ session, box }: { session: SessionId; box: CubicleBoxId }) {
	const { t } = useMessages(messages);
	const held = useThing(CubicleBox, session, box, []);
	const access = held.kind === "ready" ? held.held.can.desktop : undefined;
	const { run, error, pending } = useAction(access);
	const [info, setInfo] = useState<DesktopInfo>();
	const [connecting, setConnecting] = useState(false);
	const [live, setLive] = useState(false);
	const [failure, setFailure] = useState<"desktopFailed" | "desktopRefused">();
	const display = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (access) void run(async (ctx) => setInfo(await access.desktopInfo({}, ctx)));
	}, [access, run]);

	useEffect(() => {
		if (!access || !connecting) return;
		let disposed = false;
		let timer: ReturnType<typeof setTimeout>;
		let client: InstanceType<typeof RFB> | undefined;
		const fail = () => {
			if (disposed) return;
			setFailure("desktopFailed");
			setConnecting(false);
		};
		const start = async () => {
			const socket = await access.beginDesktop({}, BACKGROUND_CONTEXT);
			if (disposed || !display.current) return;
			if (!socket) {
				setFailure("desktopRefused");
				setConnecting(false);
				return;
			}
			timer = setTimeout(fail, 30000);
			client = new RFB(display.current, socket);
			client.scaleViewport = true;
			client.compressionLevel = 1;
			client.addEventListener("connect", () => {
				if (disposed) return;
				clearTimeout(timer);
				setLive(true);
			});
			client.addEventListener("disconnect", fail);
			client.addEventListener("securityfailure", fail);
		};
		void start().catch(fail);
		return () => {
			disposed = true;
			clearTimeout(timer);
			client?.disconnect();
			setLive(false);
		};
	}, [access, connecting]);

	if (!access)
		return (
			<div className={styles.desktopNotice}>{held.kind === "loading" ? t("loadingBoxes") : t("desktopDenied")}</div>
		);
	const eligible = info && desktopEligible(info.image);
	return (
		<div className={`${styles.surface} ${styles.previewShell}`}>
			<div className={styles.previewBar}>
				{info && <BoxBadge name={info.name} />}
				{live && <Status compact state="running" label={t("desktopLive")} />}
				<div className={styles.desktopActions}>
					{live && document.fullscreenEnabled && (
						<IconButton
							hierarchy="tertiary"
							title={t("desktopFull")}
							aria-label={t("desktopFull")}
							onClick={() => void display.current?.requestFullscreen().catch(() => {})}
						>
							<OpenInNewIcon />
						</IconButton>
					)}
					{connecting ? (
						<Button
							density="compact"
							hierarchy="tertiary"
							iconStart={<StopCircleIcon />}
							onClick={() => setConnecting(false)}
						>
							{live ? t("disconnectAccount") : t("cancel")}
						</Button>
					) : (
						<IconButton
							hierarchy="tertiary"
							aria-label={t("desktopRefresh")}
							disabled={pending}
							onClick={() => {
								setFailure(undefined);
								void run(async (ctx) => setInfo(await access.desktopInfo({}, ctx)));
							}}
						>
							<RefreshIcon />
						</IconButton>
					)}
				</div>
			</div>
			{!live && (
				<div className={styles.desktopNotice}>
					<ErrorLine text={error ?? (failure ? t(failure) : undefined)} />
					{!info ? (
						pending && t("loadingBoxes")
					) : !eligible ? (
						t("desktopUnavailable")
					) : info.state !== "running" ? (
						t("desktopPaused")
					) : !info.managed ? (
						t("desktopManaged")
					) : connecting ? (
						t("desktopStarting")
					) : (
						<>
							{!failure && <span>{t("desktopHint")}</span>}
							<Button
								density="compact"
								iconStart={<ComputerIcon />}
								disabled={pending}
								onClick={() => {
									setFailure(undefined);
									setConnecting(true);
								}}
							>
								{t("desktopConnect")}
							</Button>
						</>
					)}
				</div>
			)}
			<div ref={display} className={styles.desktopDisplay} data-live={live} />
		</div>
	);
}

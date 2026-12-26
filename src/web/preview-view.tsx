// Live browser preview view (`CubiclePreviewView`) for a port running inside a `CubicleBox`.
// Embeds the Cubicle Preview URL directly in an iframe beside the chat, with path navigation,
// reload, and an open-in-new-tab link.

import { Button, IconButton, Popover, Stack, Text } from "@earendil-works/elanor-react";
import {
	AddIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	ErrorLine,
	OpenInNewIcon,
	PublicIcon,
	RefreshIcon,
	type ThingViewProps,
	useAction,
	useMessages,
	useMessageText,
	useWatch,
} from "@earendil-works/pi-roam/v1/web";
import { type FormEvent, useEffect, useRef, useState } from "react";
import type { CubiclePreview } from "../contract.ts";
import { messages } from "../messages.ts";
import { BoxBadge, useBoxName } from "./box-badge.tsx";
import { CopyField } from "./box-components.tsx";
import styles from "./cubicle.module.css";
import { previewLink, previewLocation } from "./preview-navigation.ts";
import { PreviewTab } from "./preview-tab.tsx";

/** Members read on first answer for `CubiclePreviewView`. */
export const PREVIEW_READ = ["box", "port", "path", "problem"] as const;

// Browser history belongs to the entire Roam window. Only replay paths known to this preview.
export function PreviewHistory({
	path,
	disabled,
	onVisit,
}: {
	path: string;
	disabled: boolean;
	onVisit: (path: string) => void;
}) {
	const { t } = useMessages(messages);
	const [history, setHistory] = useState({ paths: [path], index: 0 });
	const { paths, index } = history;
	if (paths[index] !== path) {
		const next = [...paths.slice(0, index + 1), path].slice(-100);
		setHistory({ paths: next, index: next.length - 1 });
	}
	function visit(target: number) {
		const destination = paths[target];
		if (!destination) return;
		setHistory({ paths, index: target });
		onVisit(destination);
	}
	return (
		<div className={styles.previewActions}>
			<IconButton
				hierarchy="tertiary"
				density="compact"
				aria-label={t("previewBack")}
				title={t("previewBack")}
				disabled={disabled || index === 0}
				onClick={() => visit(index - 1)}
			>
				<ChevronLeftIcon />
			</IconButton>
			<IconButton
				hierarchy="tertiary"
				density="compact"
				aria-label={t("previewForward")}
				title={t("previewForward")}
				disabled={disabled || index === paths.length - 1}
				onClick={() => visit(index + 1)}
			>
				<ChevronRightIcon />
			</IconButton>
		</div>
	);
}

export function PreviewZoom({ percent, onChange }: { percent: number; onChange: (value: number) => void }) {
	const { t } = useMessages(messages);
	return (
		<Popover.Root>
			<Popover.Trigger
				render={
					<IconButton
						hierarchy="tertiary"
						density="compact"
						aria-label={t("previewZoom")}
						title={t("previewZoom")}
					/>
				}
			>
				<svg
					aria-hidden="true"
					width="16"
					height="16"
					viewBox="-3 -3 22 22"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.5"
					strokeLinecap="round"
				>
					<circle cx="6.5" cy="6.5" r="5" />
					<path d="M10 10l4.5 4.5M4.5 6.5h4M6.5 4.5v4" />
				</svg>
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner side="bottom" sideOffset={6}>
					<Popover.Popup className={styles.previewZoom} aria-label={t("previewZoom")}>
						<IconButton
							hierarchy="tertiary"
							density="compact"
							aria-label={t("previewZoomOut")}
							disabled={percent <= 50}
							onClick={() => onChange(percent - 10)}
						>
							<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
								<path d="M2 8h12" stroke="currentColor" strokeWidth="1.5" />
							</svg>
						</IconButton>
						<button
							type="button"
							className={styles.previewPercent}
							title={t("previewZoomReset")}
							onClick={() => onChange(100)}
						>
							<span aria-live="polite">{percent}%</span>
						</button>
						<IconButton
							hierarchy="tertiary"
							density="compact"
							aria-label={t("previewZoomIn")}
							disabled={percent >= 200}
							onClick={() => onChange(percent + 10)}
						>
							<AddIcon />
						</IconButton>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

type Sharing = NonNullable<ThingViewProps<typeof CubiclePreview>["held"]["can"]["sharing"]>;

const shareChoices = [
	{ hours: 1, label: "shareOneHour" },
	{ hours: 24, label: "shareOneDay" },
	{ hours: 168, label: "shareSevenDays" },
] as const;

/** Share publicly: the token link opens the app for anyone until the chosen time or Stop sharing (PRD D14). */
export function PreviewShare({ link, sharedUntil, sharing }: { link: string; sharedUntil: string; sharing: Sharing }) {
	const { t } = useMessages(messages);
	const [hours, setHours] = useState<number>(shareChoices[0].hours);
	const acting = useAction(sharing);

	return (
		<Popover.Root>
			<Popover.Trigger render={<IconButton hierarchy="tertiary" density="compact" aria-label={t("previewShare")} />}>
				<PublicIcon />
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner side="bottom" sideOffset={6}>
					<Popover.Popup className={styles.previewShare} aria-label={t("previewShare")}>
						<Stack gap="small">
							{sharedUntil ? (
								<>
									<Text>{t("previewSharedUntil", new Date(sharedUntil).toLocaleString())}</Text>
									<CopyField label={t("previewPublicLink")} value={link} />
									<Button
										hierarchy="secondary"
										disabled={acting.pending}
										onClick={() => void acting.run((ctx) => sharing.stopSharing({}, ctx))}
									>
										{t("previewStopSharing")}
									</Button>
								</>
							) : (
								<>
									<Text>{t("previewShareHint")}</Text>
									<select
										aria-label={t("previewShareFor")}
										value={hours}
										onChange={(event) => setHours(Number(event.currentTarget.value))}
									>
										{shareChoices.map((choice) => (
											<option key={choice.hours} value={choice.hours}>
												{t(choice.label)}
											</option>
										))}
									</select>
									<Button
										hierarchy="primary"
										disabled={acting.pending}
										onClick={() => void acting.run((ctx) => sharing.share({ hours }, ctx))}
									>
										{t("previewShare")}
									</Button>
								</>
							)}
							<ErrorLine text={acting.error} />
						</Stack>
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}

/** The live browser preview view (`CubiclePreviewView`). */
export function PreviewScreen({ workspace, thing, held }: ThingViewProps<typeof CubiclePreview, typeof PREVIEW_READ>) {
	const view = useRef<HTMLDivElement>(null);
	const { t } = useMessages(messages);
	const messageText = useMessageText();
	const { port, path, problem } = held.data;
	// The token link is people-only (`look`), so it stays out of PREVIEW_READ; undefined until it arrives.
	const link = useWatch(held.can.look?.browserLink);
	const url = link ?? "";
	const sharedUntil = useWatch(held.can.look?.sharedUntil) ?? "";
	const name = useBoxName(workspace, held.data.box);
	const read = held.can.read;
	const edit = held.can.edit;
	const refreshing = useAction(read);
	const navigating = useAction(edit);
	const [pathDraft, setPathDraft] = useState<string | undefined>(undefined);
	const [zoom, setZoom] = useState(100);
	const frame = useRef<HTMLIFrameElement>(null);
	const [reload, setReload] = useState({ key: 0, url: "", path: "" });
	const [observed, setObserved] = useState<{ key: string; path: string }>();
	const [pageTitle, setPageTitle] = useState("");
	const { overlap } = useAction(read);
	const frameKey = url ? JSON.stringify([url, reload.key]) : "";
	const startPath = reload.url === url && reload.path ? reload.path : path;
	const currentPath = observed?.key === frameKey ? observed.path : startPath;
	useEffect(() => {
		if (!url) return;
		const receive = (event: MessageEvent) => {
			const next = previewLocation(event, frame.current?.contentWindow, url);
			if (next) setObserved({ key: frameKey, path: next });
		};
		window.addEventListener("message", receive);
		return () => window.removeEventListener("message", receive);
	}, [url, frameKey]);
	useEffect(() => {
		setPageTitle("");
		if (!frameKey || !read?.pageTitle) return;
		let active = true;
		void overlap(async (ctx) => {
			const raw = await read.pageTitle({}, ctx);
			if (!active || !raw) return;
			// Decode HTML character references without interpreting any markup.
			const field = document.createElement("textarea");
			field.innerHTML = raw.replaceAll("<", "&lt;");
			setPageTitle(
				field.value
					.replace(/[\u202a-\u202e\u2066-\u2069]/g, "")
					.replace(/\s+/g, " ")
					.trim()
					.slice(0, 256),
			);
		});
		return () => {
			active = false;
		};
	}, [frameKey, read, overlap]);
	const autoRefreshed = useRef(false);

	// After a Pi restart, in-memory `browserUrl` is empty: automatically mint a fresh link once.
	useEffect(() => {
		if (link !== "" || read === undefined || autoRefreshed.current) {
			return;
		}

		autoRefreshed.current = true;
		refreshing.run((ctx) => read.refresh({}, ctx));
	}, [link, read, refreshing]);

	const effectivePath = pathDraft ?? currentPath;
	const problemText = problem ? messageText(problem.message) : undefined;

	const onNavigate = (event: FormEvent) => {
		event.preventDefault();
		if (edit === undefined) return;
		const value = effectivePath.trim();
		const next = value.startsWith("/") ? value : `/${value}`;
		if (next === currentPath) {
			setPathDraft(undefined);
			onReload();
			return;
		}
		if (next === path) {
			// Returning to the saved path only needs a local reload.
			setReload((previous) => ({ key: previous.key + 1, url, path }));
			setPathDraft(undefined);
			return;
		}
		navigating.run(async (ctx) => {
			await edit.navigate({ path: next }, ctx);
			setPathDraft(undefined);
		});
	};

	const onReload = () => {
		if (url === "" && read !== undefined) {
			refreshing.run((ctx) => read.refresh({}, ctx));
			return;
		}
		setReload((previous) => ({ key: previous.key + 1, url, path: currentPath }));
	};

	return (
		<div
			ref={view}
			className={`${styles.surface} ${styles.previewShell}`}
			data-cubicle-preview-view={port}
			data-main-foot=""
		>
			<PreviewTab view={view} thing={thing} port={port} pageTitle={pageTitle} />
			<div className={styles.previewBar}>
				<PreviewHistory
					key={thing}
					path={currentPath}
					disabled={!url || navigating.pending}
					onVisit={(destination) => {
						setPathDraft(undefined);
						setReload((previous) => ({ key: previous.key + 1, url, path: destination }));
					}}
				/>
				<form className={styles.previewPathForm} onSubmit={onNavigate}>
					<div className={styles.previewBrand}>
						<BoxBadge name={name || t("boxTitle")} />
					</div>
					<input
						aria-label={t("previewPath")}
						spellCheck={false}
						autoComplete="off"
						className={styles.previewPathInput}
						data-cubicle-preview-path
						disabled={edit === undefined || navigating.pending}
						onChange={(event) =>
							setPathDraft(event.currentTarget.value === currentPath ? undefined : event.currentTarget.value)
						}
						onKeyDown={(event) => {
							if (event.key === "Escape") setPathDraft(undefined);
						}}
						placeholder={t("previewPathPlaceholder")}
						value={effectivePath}
					/>
					{edit !== undefined && pathDraft !== undefined && pathDraft !== currentPath ? (
						<Button density="compact" disabled={navigating.pending} hierarchy="secondary" type="submit">
							{t("previewGo")}
						</Button>
					) : null}
				</form>

				<div className={styles.previewActions}>
					{url ? <PreviewZoom percent={zoom} onChange={setZoom} /> : null}
					{url && held.can.sharing ? (
						<PreviewShare link={url} sharedUntil={sharedUntil} sharing={held.can.sharing} />
					) : null}
					<IconButton
						hierarchy="tertiary"
						density="compact"
						aria-label={t("previewReload")}
						data-cubicle-preview-reload
						disabled={refreshing.pending}
						onClick={onReload}
						title={t("previewReload")}
					>
						<RefreshIcon />
					</IconButton>
					{url ? (
						<a
							aria-label={t("previewOpenTab")}
							className={styles.previewOpenLink}
							data-cubicle-preview-open-tab
							href={previewLink(url, currentPath)}
							rel="noopener noreferrer"
							target="_blank"
							title={t("previewOpenTab")}
						>
							<OpenInNewIcon />
						</a>
					) : null}
				</div>
			</div>

			{url ? (
				<div className={styles.previewViewport}>
					<iframe
						style={{ width: `${10000 / zoom}%`, height: `${10000 / zoom}%`, transform: `scale(${zoom / 100})` }}
						allow="clipboard-read; clipboard-write"
						className={styles.previewFrame}
						data-cubicle-preview-frame
						key={frameKey}
						ref={frame}
						src={previewLink(url, startPath, window.location.origin)}
						title={`Cubicle Preview :${port}`}
					/>
				</div>
			) : (
				<div className={styles.previewEmpty}>
					<Stack align="center" gap="small">
						<Text>{refreshing.pending ? t("previewConnecting") : t("previewUnavailable")}</Text>
						<ErrorLine
							text={
								refreshing.error ??
								(problemText
									? problem?.details
										? `${problemText} (${problem.details})`
										: problemText
									: undefined)
							}
						/>
						{read !== undefined ? (
							<Button
								disabled={refreshing.pending}
								hierarchy="primary"
								iconStart={<RefreshIcon />}
								onClick={() => refreshing.run((ctx) => read.refresh({}, ctx))}
								pending={refreshing.pending}
							>
								{t("previewRefreshLink")}
							</Button>
						) : null}
					</Stack>
				</div>
			)}
		</div>
	);
}

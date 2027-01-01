import { createPortal, PublicIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type RefObject, useEffect, useState } from "react";
import type { CubiclePreviewId } from "../contract.ts";
import { messages } from "../messages.ts";
import badgeStyles from "./box-badge.module.css";
import styles from "./cubicle.module.css";

// Pi Roam's session layout only assigns icons to built-in parts. Decorate the
// matching thing tab without replacing the tab controls for every plugin.
export function PreviewTab({
	view,
	thing,
	port,
	pageTitle,
}: {
	view: RefObject<HTMLDivElement | null>;
	thing: CubiclePreviewId;
	port: number;
	pageTitle: string;
}) {
	const { t } = useMessages(messages);
	const [tab, setTab] = useState<HTMLElement | null>(null);
	useEffect(() => {
		const layout = view.current?.closest("[data-pane-layout]");
		if (!layout) return;
		const pane = CSS.escape(`thing:${thing}`);
		const selector = `:is([data-pane-tab="${pane}"],[data-pane-chip="${pane}"]) [role="tab"]`;
		// A split or a switch to the narrow layout can remount the tab independently.
		let current: HTMLElement | null = null;
		const sync = () => {
			if (current && layout.contains(current)) return;
			current = layout.querySelector<HTMLElement>(selector);
			setTab(current);
		};
		sync();
		const observer = new MutationObserver(sync);
		observer.observe(layout, { childList: true, subtree: true });
		return () => observer.disconnect();
	}, [view, thing]);
	const [title, setTitle] = useState("");
	useEffect(() => {
		const label = tab?.querySelector("[data-pane-title]");
		if (!label) {
			setTitle("");
			return;
		}
		const read = () => setTitle(label.textContent?.trim() ?? "");
		read();
		const observer = new MutationObserver(read);
		observer.observe(label, { childList: true, characterData: true, subtree: true });
		return () => observer.disconnect();
	}, [tab]);
	if (!tab) return null;
	const standard = title === `Preview :${port}` || title === `Live preview :${port}` || title === `Browser :${port}`;
	const label = standard ? pageTitle : title;
	return createPortal(
		<span className={styles.previewTab} data-browser-title="">
			<span
				role="img"
				className={`${badgeStyles.badge} ${styles.previewPort}`}
				aria-label={`${t("browser")}, ${t("previewPort")} ${port}`}
			>
				<PublicIcon />
				{port}
			</span>
			{label && (
				<bdi className={styles.previewPageTitle} title={label}>
					{label}
				</bdi>
			)}
		</span>,
		tab,
	);
}

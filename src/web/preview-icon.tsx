import { ThingPlace } from "@earendil-works/pi-roam/v1";
import { createPortal, PublicIcon, useHeld } from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useRef, useState } from "react";
import { CubiclePreview, type CubiclePreviewId } from "../contract.ts";
import styles from "./cubicle.module.css";

function generatedPort(name: string) {
	return /^(?:Browser|Live preview|Preview) :(\d{1,5})$/.exec(name)?.[1];
}

// Roam supplies only the kind icon to this plugin. Keep the FileCard title's
// original button or link, including its click handler and accessible Open action.
function compactCardTitle(card: HTMLElement, actualPort?: number) {
	let active: { node: Text; name: string; label: string } | undefined;
	const sync = () => {
		const title = card.querySelector(":scope > :is(button, a)[id]");
		const node = title?.firstChild;
		if (!(node instanceof Text) || node.nextSibling) return;
		if (active?.node === node && node.data === active.label) return;
		const generated = generatedPort(node.data);
		const label = generated ?? (actualPort ? `${actualPort} ${node.data}` : undefined);
		active = label ? { node, name: node.data, label } : undefined;
		if (label) node.data = label;
	};
	const observer = new MutationObserver(sync);
	observer.observe(card, { childList: true, characterData: true, subtree: true });
	sync();
	return () => {
		observer.disconnect();
		if (active && active.node.data === active.label) active.node.data = active.name;
	};
}

export function PreviewIcon() {
	const icon = useRef<HTMLSpanElement>(null);
	const [card, setCard] = useState<HTMLElement>();
	const thing = card?.dataset.thingsShown as CubiclePreviewId | undefined;
	const place = useHeld(ThingPlace, thing ? { thing } : undefined, ["workspace"]);
	const workspace = place.kind === "ready" ? place.held.data.workspace : undefined;
	const preview = useHeld(CubiclePreview.contract, workspace && thing ? { workspace, thing } : undefined, ["port"]);
	const actualPort = preview.kind === "ready" ? preview.held.data.port : undefined;
	useLayoutEffect(() => {
		if (card) return compactCardTitle(card, actualPort);
	}, [card, actualPort]);
	const [item, setItem] = useState<HTMLElement | null>(null);
	const [port, setPort] = useState<string>();
	useLayoutEffect(() => {
		const card = icon.current?.closest<HTMLElement>("[data-things-shown]");
		if (card) {
			setCard(card);
			return;
		}
		const row = icon.current?.closest<HTMLElement>("[data-coding-add-thing]");
		if (!row) return;
		setItem(row);
		const observer = new MutationObserver(() => setName(row.title));
		function setName(name: string) {
			setPort(generatedPort(name));
		}
		setName(row.title);
		observer.observe(row, { attributes: true, attributeFilter: ["title"] });
		return () => observer.disconnect();
	}, []);
	return (
		<>
			<span ref={icon} className={styles.previewIcon}>
				<PublicIcon />
			</span>
			{item && port && createPortal(<span className={styles.menuPort}>{port}</span>, item)}
		</>
	);
}

import { CopyButton } from "@earendil-works/elanor-react";
import { useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useId, useState } from "react";
import { type BaseImage, type BoxOptions, type BoxSize, type BoxSizeInfo, IMAGES, SIZES } from "../contract.ts";
import { messages } from "../messages.ts";
import styles from "./cubicle.module.css";
import type { useAccountManager } from "./environment-picker.tsx";

const sizeNames = new Map(Object.entries({ small: "Small", default: "Medium", large: "Large", xlarge: "XLarge" }));

const sizeName = (size: string) => sizeNames.get(size) ?? size;

/**
 * Cubicle's sizes and base images as picker choices, read once through `manage` (the account's, or a project's reader).
 * Until Cubicle answers, and without `manage`, they're the contract's sizes and image IDs with no resources.
 */
export function useBoxOptions(
	manage: Pick<NonNullable<ReturnType<typeof useAccountManager>>, "boxOptions"> | undefined,
) {
	const { t } = useMessages(messages);
	const load = useAction().overlap;
	const [listed, setListed] = useState<BoxOptions>();
	useEffect(() => {
		if (manage) {
			void load((ctx) => manage.boxOptions({}, ctx)).then((read) => read.kind === "done" && setListed(read.value));
		}
	}, [manage, load]);

	const specs = ({ vcpus, memoryMiB, diskGiB, allowed }: BoxSizeInfo) =>
		` · ${t("sizeSpecs", vcpus, memoryMiB / 1024, diskGiB, allowed)}`;

	return {
		sizes:
			listed?.sizes.map((info) => ({ value: info.id, label: sizeName(info.id) + specs(info) })) ??
			SIZES.map((value) => ({ value, label: sizeName(value) })),
		images:
			listed?.images.map(({ id, name }) => ({ value: id, label: name })) ??
			IMAGES.flatMap((id) => (id ? [{ value: id, label: id }] : [])),
		info: (size: string) => listed?.sizes.find(({ id }) => id === size),
	};
}

export function CopyField({ label, value }: { label: string; value: string }) {
	return (
		<div className={styles.keyValue}>
			<span>{label}</span>
			<div className={styles.codeRow}>
				<code title={value}>{value}</code>
				<CopyButton value={value} />
			</div>
		</div>
	);
}

// Dashboard StatusLoader geometry, clockwise from the top left.
const border = [0, 1, 2, 3, 7, 11, 15, 14, 13, 12, 8, 4];
export function Status({ state, label, compact = false }: { state: string; label?: string; compact?: boolean }) {
	const moving = ["creating", "starting", "pausing", "restoring", "deleting"].includes(state);
	const text = label ?? state.charAt(0).toUpperCase() + state.slice(1);
	const target = state === "starting" ? "Running" : state === "pausing" ? "Paused" : undefined;
	return (
		<span className={styles.status} data-state={state} data-moving={moving}>
			<svg
				aria-hidden="true"
				width="15"
				height="15"
				viewBox="0 0 15 15"
				fill="currentColor"
				shapeRendering="crispEdges"
			>
				{border.map((cell, step) => (
					<rect
						key={cell}
						x={(cell % 4) * 4}
						y={Math.floor(cell / 4) * 4}
						width="3"
						height="3"
						style={moving ? { animationDelay: `${step * 100 - 1200}ms` } : undefined}
					/>
				))}
				{!moving && state !== "unknown" && <rect x="4" y="4" width="7" height="7" />}
			</svg>
			{compact ? <span title={text}>{text}</span> : text}
			{!compact && !label && target && ` → ${target}`}
		</span>
	);
}

function ResourceSquares({ count, label, unit }: { count: number; label?: string; unit: string }) {
	return (
		<div className={label ? styles.resource : styles.compactResource}>
			{label && <span>{label}</span>}
			<span className={styles.squares} aria-hidden="true">
				{Array.from({ length: count }, (_, i) => i + 1).map((n) => (
					<span key={n} />
				))}
			</span>
			<span>
				{count} {unit}
			</span>
		</div>
	);
}

export function CompactSize({ size, info }: { size: string; info: BoxSizeInfo | undefined }) {
	if (!info) {
		return <span>{sizeName(size)}</span>;
	}

	return (
		<div className={styles.compactSize}>
			<ResourceSquares count={info.vcpus} unit="vCPU" />
			<ResourceSquares count={info.memoryMiB / 1024} unit="GiB" />
		</div>
	);
}

export function Resources({ size, state, info }: { size: string; state?: string; info: BoxSizeInfo | undefined }) {
	return (
		<div className={styles.resources}>
			<div className={styles.sectionHeader}>
				{state && <span>{sizeName(size)}</span>}
				{info && <span className={styles.disk}>{info.diskGiB} GiB disk</span>}
				{state && <Status state={state} />}
			</div>
			{info && (
				<>
					<ResourceSquares label="CPU" count={info.vcpus} unit="vCPU" />
					<ResourceSquares label="MEM" count={info.memoryMiB / 1024} unit="GiB" />
				</>
			)}
		</div>
	);
}

export const defaultImageId = "debian-desktop";

type Options = {
	size: BoxSize | "";
	image: BaseImage;
	disabled: boolean;
	onSize: (size: BoxSize | "") => void;
	onImage: (image: BaseImage) => void;
	account?: boolean;
	inherit?: boolean;
	options: ReturnType<typeof useBoxOptions>;
};

export function BoxOptionRows({ size, image, disabled, onSize, onImage, account, inherit, options }: Options) {
	const { t } = useMessages(messages);
	const sizeId = useId();
	const imageId = useId();
	const sizeControl = (
		<>
			<select
				id={sizeId}
				className={styles.select}
				data-cubicle-default-size={account || undefined}
				data-cubicle-box-size={!account || undefined}
				disabled={disabled}
				onChange={(event) => onSize(event.target.value as BoxSize | "")}
				value={size}
			>
				{inherit && <option value="">{t("accountDefault")}</option>}
				{options.sizes.map(({ value: s, label }) => (
					<option key={s} value={s}>
						{label}
					</option>
				))}
			</select>
			{size && <Resources size={size} info={options.info(size)} />}
		</>
	);
	const imageControl = (
		<select
			id={imageId}
			className={styles.select}
			data-cubicle-default-image={account || undefined}
			data-cubicle-box-image={!account || undefined}
			disabled={disabled}
			onChange={(event) => onImage(event.target.value as BaseImage)}
			value={image}
		>
			{inherit && <option value="">{t("accountDefault")}</option>}
			{options.images.map(({ value, label }) => (
				<option key={value} value={value}>
					{label}
				</option>
			))}
		</select>
	);
	return (
		<>
			<tr>
				<th scope="row">
					<label htmlFor={sizeId}>{t("sizeLabel")}</label>
				</th>
				<td>{sizeControl}</td>
			</tr>
			<tr>
				<th scope="row">
					<label htmlFor={imageId}>{t("baseImageLabel")}</label>
				</th>
				<td>{imageControl}</td>
			</tr>
		</>
	);
}

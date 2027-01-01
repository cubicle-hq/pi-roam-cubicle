import { CopyButton } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useId } from "react";
import { type BaseImage, type BoxSize, IMAGES, SIZES } from "../contract.ts";
import { messages } from "../messages.ts";
import styles from "./cubicle.module.css";

// Cubicle SDK size IDs and published sandbox-v2 active compute rates (USD/hour).
const specs = {
	small: { name: "Small", cpu: 2, memory: 4, hourly: 0.012 },
	default: { name: "Medium", cpu: 4, memory: 8, hourly: 0.024 },
	large: { name: "Large", cpu: 8, memory: 16, hourly: 0.048 },
	xlarge: { name: "XLarge", cpu: 16, memory: 32, hourly: 0.096 },
} satisfies Record<BoxSize, unknown>;

const imageNames = {
	"debian-desktop": "Debian desktop",
	"debian-cloud": "Debian server",
	"omarchy-desktop": "Omarchy desktop",
	"ubuntu-ci": "Ubuntu CI",
};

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

export function CompactSize({ size }: { size: string }) {
	const id = SIZES.find((s) => s === size);
	if (!id) return <span>{size}</span>;
	const spec = specs[id];
	return (
		<div className={styles.compactSize}>
			<ResourceSquares count={spec.cpu} unit="vCPU" />
			<ResourceSquares count={spec.memory} unit="GiB" />
		</div>
	);
}

export function Resources({ size, state }: { size: string; state?: string }) {
	const id = SIZES.find((s) => s === size);
	const spec = id && specs[id];
	return (
		<div className={styles.resources}>
			<div className={styles.sectionHeader}>
				{state && <span>{spec?.name ?? size}</span>}
				{spec && <span className={styles.rate}>${(spec.hourly / 60).toFixed(4)}/min while running</span>}
				{state && <Status state={state} />}
			</div>
			{spec && (
				<>
					<ResourceSquares label="CPU" count={spec.cpu} unit="vCPU" />
					<ResourceSquares label="MEM" count={spec.memory} unit="GiB" />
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
};

export function BoxOptionRows({ size, image, disabled, onSize, onImage, account = false, inherit = false }: Options) {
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
				{SIZES.map((s) => (
					<option key={s} value={s}>
						{specs[s].name}
					</option>
				))}
			</select>
			{size && <Resources size={size} />}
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
			{IMAGES.map(
				(img) =>
					img && (
						<option key={img} value={img}>
							{imageNames[img]}
						</option>
					),
			)}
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

import { idOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { useThing, useThings, useWatch } from "@earendil-works/pi-roam/v1/web";
import { CubicleBox } from "../contract.ts";
import styles from "./box-badge.module.css";
import { CubicleLogo } from "./cubicle-logo.tsx";

export function useBoxName(workspace: WorkspaceId, machine: MachineId | undefined) {
	const boxes = useThings(workspace, { kind: CubicleBox });
	const row =
		boxes.kind === "ready" && machine
			? boxes.rows.find((item) => item.thing === machine && item.available && item.letIn && !item.hidden)
			: undefined;
	const box = useThing(CubicleBox, workspace, row ? idOf(CubicleBox, row) : undefined, []);
	const remoteName = useWatch(box.kind === "ready" ? box.held.can.edit?.boxName : undefined);
	return row ? remoteName || row.name : undefined;
}

export function BoxBadge({ name }: { name: string }) {
	return (
		<bdi className={styles.badge} title={name}>
			<CubicleLogo />
			<span className={styles.name}>{name}</span>
		</bdi>
	);
}

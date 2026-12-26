// The snapshots on a Box's page (PRD D12): the org's snapshot slots, then each snapshot holding one. This Box's own
// snapshots get Restore, New Box from this and Delete, since Cubicle restores a snapshot only onto the Box it came from.

import { Button, Text } from "@earendil-works/elanor-react";
import {
	ErrorLine,
	RowList,
	type ThingSettingsProps,
	useAction,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useState } from "react";
import type { CubicleBox, SnapshotQuota } from "../contract.ts";
import { messages } from "../messages.ts";
import styles from "./cubicle.module.css";

/** How many of the org's snapshot slots are used, and when none is free, that a rebuild needs one (R1.27). */
export function SlotsLine({ slots: { max, holders } }: { slots: SnapshotQuota }) {
	const { t } = useMessages(messages);
	const used = holders.length;

	return (
		<ValueRow
			label={max === undefined ? t("quotaUnlimited", used) : t("quotaUsed", used, max)}
			description={max !== undefined && used >= max ? t("quotaFull") : undefined}
		/>
	);
}

const actions = ["restore", "newBoxFrom", "deleteSnapshot"] as const;

type Restoring = NonNullable<ThingSettingsProps<typeof CubicleBox>["held"]["can"]["restoring"]>;

type Members = "snapshots" | (typeof actions)[number];

type SnapshotsProps = { restoring: Pick<Restoring, Members>; boxId: string; readOnly: boolean | undefined };

/** The org's slots, what holds them, and this Box's snapshots' actions; read on mount, so Take snapshot re-keys it. */
export function BoxSnapshots({ restoring, boxId, readOnly }: SnapshotsProps) {
	const { t } = useMessages(messages);
	const listing = useAction();
	const acting = useAction();
	const [slots, setSlots] = useState<SnapshotQuota>();
	const [made, setMade] = useState("");
	const list = listing.overlap;

	const load = useCallback(
		() => list((ctx) => restoring.snapshots({}, ctx)).then((read) => read.kind === "done" && setSlots(read.value)),
		[list, restoring],
	);

	const act = (action: (typeof actions)[number], { id, name }: SnapshotQuota["holders"][number]) =>
		acting.run(async (ctx) => {
			await restoring[action]({ snapshot: id }, ctx);
			setMade(action === "newBoxFrom" ? t("newBoxMade", name) : "");
			await load();
		});

	useEffect(() => {
		void load();
	}, [load]);

	if (!slots) {
		return <ErrorLine text={listing.error} />;
	}

	return (
		<section className={styles.settingsSection}>
			<h3>{t("quotaHeading")}</h3>
			<Text>{t("snapshotsHint")}</Text>
			<RowList>
				<SlotsLine slots={slots} />
				{slots.holders.map((holder) => (
					<ValueRow
						key={holder.id}
						label={holder.name}
						value={holder.project ? t("projectSnapshot") : t("snapshotFromBox", holder.box)}
						control={
							holder.boxId === boxId && !readOnly
								? actions.map((action) => (
										<Button
											key={action}
											density="compact"
											disabled={acting.pending}
											hierarchy="tertiary"
											onClick={() => void act(action, holder)}
										>
											{t(action)}
										</Button>
									))
								: undefined
						}
					/>
				))}
			</RowList>
			{made && <Text>{made}</Text>}
			<ErrorLine text={listing.error ?? acting.error} />
		</section>
	);
}

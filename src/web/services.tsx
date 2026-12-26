// The services of a Box's page (PRD D10): each service from the repo's .amp/services.yaml with its state and restarts,
// Restart, and its last 100 log lines. Reading the list never wakes the Box; Restart and Logs do, through the wake gate.

import { Button, Text } from "@earendil-works/elanor-react";
import { ErrorLine, type ThingSettingsProps, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useState } from "react";
import type { BoxService, CubicleBox } from "../contract.ts";
import { messages } from "../messages.ts";
import styles from "./cubicle.module.css";

type Edit = NonNullable<ThingSettingsProps<typeof CubicleBox>["held"]["can"]["edit"]>;

type Members = "services" | "restartService" | "serviceLogs";

type ServicesProps = { edit: Pick<Edit, Members>; boxState: string | undefined; readOnly: boolean | undefined };

/** The Box's services, or a line saying they show once it runs; nothing on a Box with none. */
export function BoxServices({ edit, boxState, readOnly }: ServicesProps) {
	const { t } = useMessages(messages);
	const listing = useAction();
	const acting = useAction();
	const [services, setServices] = useState<readonly BoxService[] | null>();
	const [logs, setLogs] = useState<{ name: string; text: string }>();
	const list = listing.overlap;

	const load = useCallback(
		() => list((ctx) => edit.services({}, ctx)).then((read) => read.kind === "done" && setServices(read.value)),
		[list, edit],
	);

	const restart = (name: string) =>
		acting.run(async (ctx) => {
			await edit.restartService({ name }, ctx);
			await load();
		});

	const readLogs = (name: string) =>
		acting.run(async (ctx) => setLogs({ name, text: await edit.serviceLogs({ name }, ctx) }));

	const actions = [
		["restartService", restart],
		["serviceLogs", readLogs],
	] as const;

	// Read again whenever the Box's state changes, so a Box that wakes or pauses shows its services, or the line.
	useEffect(() => {
		if (boxState !== "deleted") {
			void load();
		}
	}, [load, boxState]);

	if (services === undefined || services?.length === 0) {
		return <ErrorLine text={listing.error} />;
	}

	return (
		<section className={styles.settingsSection}>
			<h3>{t("servicesHeading")}</h3>
			{services === null ? (
				<Text>{t("servicesWhenRunning")}</Text>
			) : (
				<table className={styles.boxTable} aria-label={t("servicesHeading")}>
					<thead>
						<tr>
							<th scope="col">{t("serviceColumn")}</th>
							<th scope="col">{t("serviceStateColumn")}</th>
							<th scope="col">{t("restartsColumn")}</th>
							{!readOnly && <th scope="col">{t("keyActions")}</th>}
						</tr>
					</thead>
					<tbody>
						{services.map(({ name, state, restarts, recentRestarts, healthy }) => (
							<tr key={name}>
								<th scope="row">{name}</th>
								<td>{healthy ? state : t("unhealthy", recentRestarts)}</td>
								<td>{restarts}</td>
								{!readOnly && (
									<td>
										{actions.map(([label, act]) => (
											<Button
												key={label}
												density="compact"
												disabled={acting.pending}
												hierarchy="tertiary"
												onClick={() => void act(name)}
											>
												{t(label)}
											</Button>
										))}
									</td>
								)}
							</tr>
						))}
					</tbody>
				</table>
			)}
			{logs && (
				<>
					<h4>{t("serviceLogsOf", logs.name)}</h4>
					<pre className={styles.serviceLogs}>{logs.text || t("noServiceLogs")}</pre>
				</>
			)}
			<ErrorLine text={listing.error ?? acting.error} />
		</section>
	);
}

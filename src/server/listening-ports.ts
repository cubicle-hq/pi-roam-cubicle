import type { Context } from "@earendil-works/pi-roam/v1";
import type { MachineHost } from "@earendil-works/pi-roam/v1/server/environments";

// Linux TCP state 0A is LISTEN. Only emit local port numbers from the Box,
// never peer addresses or process arguments. IPv6 may be disabled.
export async function listeningPorts(env: Pick<MachineHost["env"], "exec">, ctx: Context) {
	const result = new Set<number>();
	let pending = "";
	const read = await env.exec(
		[
			"/bin/sh",
			"-c",
			`set -- /proc/net/tcp
if [ -r /proc/net/tcp6 ]; then set -- "$@" /proc/net/tcp6; fi
exec awk '$4 == "0A" {split($2, localaddr, ":"); print localaddr[2]}' "$@"`,
		],
		{
			timeout: 5000,
			onOutput(text, _ctx, { stream }) {
				if (stream !== "stdout") return;
				const lines = (pending + text).split("\n");
				pending = lines.pop() ?? "";
				for (const line of lines) {
					if (!/^[a-f0-9]{4}$/i.test(line)) continue;
					const port = Number.parseInt(line, 16);
					if (port) result.add(port);
				}
			},
		},
		ctx,
	);
	if (!read.ok) throw read.error;
	if (read.value.exitCode !== 0) throw new Error("Could not read the Box TCP listener list.");
	return [...result].sort((a, b) => a - b);
}

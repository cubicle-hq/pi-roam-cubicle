// Shared helper for opening a `pi-env` SSH connection to a Cubicle Box over Cubicle's SSH Gateway.
// Imported by both `server.ts` and `worker.ts` (types-only API imports so each facet passes its own runtime).

import type { PiEnvDaemons, RemotePlatform, SshConnectOptions, sshConnection } from "@earendil-works/pi-roam/v1/worker";
import type { CubicleBoxId } from "../contract.ts";
import type { CubicleTarget } from "../own.ts";

/** Runtime helpers each facet supplies (`sshConnection` and `piEnvDaemons`). */
export type CubicleSshConnecting = {
	readonly sshConnection: typeof sshConnection;
	readonly piEnvDaemons: () => PiEnvDaemons;
};

/** Opens a new `pi-env` SSH connection to the prepared Cubicle Box target. */
export function connectToBox(
	target: CubicleTarget,
	connecting: CubicleSshConnecting,
): ReturnType<typeof sshConnection> {
	const { revision: _revision, ...address } = target;
	const options: SshConnectOptions = {
		...address,
		// Load Cubicle’s login profile for noninteractive tools and child processes too.
		loginShell: true,
		binary: (remote) => daemonOf(remote, connecting.piEnvDaemons()),
	};
	return connecting.sshConnection(options);
}

/** Stable `FileSystem.id` namespace for a Cubicle Box across server and workers. */
export function filesOf(machine: CubicleBoxId): string {
	return `cubicle.boxes:${machine}`;
}

function daemonOf(remote: RemotePlatform, daemons: PiEnvDaemons): string {
	const daemon = daemons.for(remote);
	if (daemon === undefined) throw new Error(`cubicle: no pi-env daemon for ${remote.platform}-${remote.arch} here`);
	return daemon;
}

// Session worker's connections for `CubicleBox` (`MachineEnvs`), each through the server's SSH relay (TDD D15):
// keeps one `pi-env` connection per Box while its relay target stays the same,
// and replaces it whenever the Box or account revision changes. A lost connection starts again only once the server's
// wake gate lets it, so a reconnect can't wake a Box a person or the loop just paused.

import type { Context, WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	Connection,
	type ConnectionFetch,
	type connectionFetch,
	type ExecutionEnv,
	type openProcess,
	type RemoteExecutionEnv,
	type RemoteInfo,
} from "@earendil-works/pi-roam/v1/worker";
import type { MachineProcess, MachineProcessOptions } from "@earendil-works/pi-roam/v1/worker/environments";
import type { HarnessLocation } from "@earendil-works/pi-roam/v1/worker/harness";
import type { CubicleBoxId } from "../contract.ts";
import type { CubicleRelayTarget } from "../own.ts";
import { relayed } from "../shared/relayed.ts";
import { filesOf } from "../shared/ssh-connection.ts";

/** Runtime dependencies for `BoxConnections`. */
export type BoxConnecting = {
	/** Takes one reference to the session's relay ticket for `machine`, through the server's wake gate. */
	readonly lookup: (machine: CubicleBoxId, workspace: WorkspaceId, context: Context) => Promise<CubicleRelayTarget>;
	/** Gives back one reference `lookup` took. */
	readonly drop: (machine: CubicleBoxId, workspace: WorkspaceId, ticket: string) => Promise<void>;
	readonly RemoteExecutionEnv: typeof RemoteExecutionEnv;
	readonly openProcess: typeof openProcess;
	readonly connectionFetch: typeof connectionFetch;
};

type Kept = {
	readonly workspace: WorkspaceId;
	readonly target: CubicleRelayTarget;
	readonly connection: Connection;
	readonly http: ConnectionFetch;
};

/** Keeps one `pi-env` connection per Cubicle Box for the lifetime of a session worker. */
export class BoxConnections {
	readonly #connecting: BoxConnecting;
	readonly #kept = new Map<CubicleBoxId, Kept>();
	#closed = false;

	constructor(connecting: BoxConnecting) {
		this.#connecting = connecting;
	}

	async env(
		machine: CubicleBoxId,
		workspace: WorkspaceId,
		location: HarnessLocation,
		context: Context,
	): Promise<ExecutionEnv> {
		const { connection } = await this.#connected(machine, workspace, context);
		return new this.#connecting.RemoteExecutionEnv({ connection, id: filesOf(machine), cwd: location.folder });
	}

	async process(
		machine: CubicleBoxId,
		workspace: WorkspaceId,
		location: HarnessLocation,
		options: MachineProcessOptions,
		context: Context,
	): Promise<MachineProcess> {
		const { connection } = await this.#connected(machine, workspace, context);
		return this.#connecting.openProcess(connection, { ...options, cwd: location.folder });
	}

	async fetch(
		machine: CubicleBoxId,
		workspace: WorkspaceId,
		input: string | URL | Request,
		init: RequestInit | undefined,
		context: Context,
	): Promise<Response> {
		const { http } = await this.#connected(machine, workspace, context);
		return http.fetch(input, init);
	}

	async info(machine: CubicleBoxId, workspace: WorkspaceId, context: Context): Promise<RemoteInfo> {
		const { connection } = await this.#connected(machine, workspace, context);
		return connection.info(context.abortSignal);
	}

	close(): void {
		this.#closed = true;
		for (const [machine, kept] of this.#kept) this.#close(machine, kept);
		this.#kept.clear();
	}

	async #connected(machine: CubicleBoxId, workspace: WorkspaceId, context: Context): Promise<Kept> {
		const target = await this.#connecting.lookup(machine, workspace, context);
		const kept = this.#kept.get(machine);

		if (this.#closed) {
			this.#give(machine, workspace, target.ticket);
			throw new Error("cubicle: the worker's SSH connections closed");
		}

		// The kept connection already holds a reference to its ticket, so the one this lookup took goes back.
		if (kept !== undefined && sameTarget(kept.target, target)) {
			this.#give(machine, workspace, target.ticket);

			return kept;
		}

		if (kept !== undefined) this.#close(machine, kept);
		const connection = new Connection({ transport: relayed(target.socket, target.ticket) });
		const next: Kept = { workspace, target, connection, http: this.#connecting.connectionFetch(connection) };
		this.#kept.set(machine, next);

		return next;
	}

	#close(machine: CubicleBoxId, { workspace, target, connection, http }: Kept): void {
		http.close();
		void connection.close();
		this.#give(machine, workspace, target.ticket);
	}

	#give(machine: CubicleBoxId, workspace: WorkspaceId, ticket: string): void {
		this.#connecting.drop(machine, workspace, ticket).catch(() => undefined);
	}
}

function sameTarget(a: CubicleRelayTarget, b: CubicleRelayTarget): boolean {
	return a.socket === b.socket && a.ticket === b.ticket && a.revision === b.revision;
}

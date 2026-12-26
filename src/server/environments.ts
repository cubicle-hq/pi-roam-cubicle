import { CubicleApiError, type Environment } from "@cubicle-hq/sdk";
import { invalid } from "@earendil-works/pi-roam/v1";
import type { ProxyEnvironment } from "../contract.ts";
import { messages } from "../messages.ts";
import type { CubicleClient } from "./client.ts";

// SDK 0.5.1 passes through the Controller's policy but predates its types.
// Copy only display metadata. Even non-secret variables can have values here.
export function describeEnvironment(env: Environment): ProxyEnvironment {
	const rules: ProxyEnvironment["rules"][number][] = [];
	let directSecrets = 0;
	let plainVariables = 0;
	for (const variable of env.variables) {
		if (!variable.secret) {
			plainVariables++;
			continue;
		}
		const { proxy } = variable as typeof variable & { proxy?: Omit<ProxyEnvironment["rules"][number], "name"> };
		if (
			!proxy ||
			!proxy.hosts?.length ||
			!["reference", "automatic"].includes(proxy.mode) ||
			!["bearer", "x-api-key"].includes(proxy.auth) ||
			(proxy.mode === "automatic" && (!proxy.methods?.length || !proxy.paths?.length))
		) {
			directSecrets++;
			continue;
		}
		rules.push({
			name: variable.name,
			mode: proxy.mode,
			auth: proxy.auth,
			hosts: proxy.hosts,
			methods: proxy.methods ?? [],
			paths: proxy.paths ?? [],
		});
	}
	return { boxCount: env.boxCount ?? 0, name: env.name, rules, directSecrets, plainVariables };
}

export async function readEnvironments<T>(read: () => Promise<T>): Promise<T> {
	try {
		return await read();
	} catch (error) {
		const denied = error instanceof CubicleApiError && error.status === 403;
		throw invalid("args", "cubicle: environment lookup failed", {
			message: messages.message(denied ? "environmentDenied" : "environmentFailed"),
		});
	}
}

export async function checkProxyEnvironment(
	client: CubicleClient,
	name: string,
	signal: AbortSignal | undefined,
	org?: string,
) {
	if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name)) {
		throw invalid("args", "cubicle: invalid environment name", { message: messages.message("environmentFailed") });
	}
	const env = describeEnvironment(await readEnvironments(() => client.environments.get(name, { signal, org })));
	if (env.name !== name || !env.rules.length || env.directSecrets) {
		throw invalid("args", "cubicle: unsafe proxy environment", { message: messages.message("environmentUnsafe") });
	}
}

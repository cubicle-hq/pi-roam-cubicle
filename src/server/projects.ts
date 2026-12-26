import { isDeepStrictEqual } from "node:util";
import { invalid } from "@earendil-works/pi-roam/v1";
import type { ProjectEdit, ProxyRule, ProxySource } from "../contract.ts";
import { messages } from "../messages.ts";
import { validName, validValue } from "../shared/projects.ts";
import type { CubicleClient } from "./client.ts";
import { describeEnvironment } from "./environments.ts";

export function projectError() {
	return invalid("args", "cubicle: project write failed", { message: messages.message("publishFailed") });
}

export async function publishProject(
	client: CubicleClient,
	args: ProjectEdit,
	sources: ReadonlyMap<string, ProxySource>,
	signal?: AbortSignal,
) {
	try {
		const { project, create, org, endpoint, changes } = args;
		if (!/^pi-[a-z0-9][a-z0-9-]{0,59}$/.test(project) || changes.length < 1 || changes.length > 64)
			throw projectError();
		const variables: Record<
			string,
			{
				secret: true;
				value: string;
				proxy: Omit<ProxyRule, "name" | "methods" | "paths"> & Partial<Pick<ProxyRule, "methods" | "paths">>;
			} | null
		> = Object.create(null);
		for (const { rule, input } of changes) {
			const { name, methods, paths, ...base } = rule;
			if (!validName(name) || Object.hasOwn(variables, name)) throw projectError();
			if (input === null) {
				if (create) throw projectError();
				variables[name] = null;
				continue;
			}
			if (!base.hosts.length || (base.mode === "automatic" && (!methods.length || !paths.length)))
				throw projectError();
			let value: string;
			if ("source" in input) {
				const source = sources.get(input.source);
				if (!source || !isDeepStrictEqual(source.rule, rule)) throw projectError();
				const bytes = await source.provide({ org, endpoint, project }, signal);
				try {
					value = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
				} finally {
					bytes.fill(0);
				}
			} else value = input.value;
			if (!validValue(value)) throw projectError();
			variables[name] = {
				secret: true,
				value,
				proxy: { ...base, ...(methods.length ? { methods } : {}), ...(paths.length ? { paths } : {}) },
			};
		}
		const options = { org, signal };
		const initial = Object.fromEntries(
			Object.entries(variables).filter(
				(entry): entry is [string, NonNullable<(typeof variables)[string]>] => entry[1] !== null,
			),
		);
		const result = describeEnvironment(
			create
				? await client.environments.create(project, {
						...options,
						variables: initial,
					})
				: await client.environments.update(project, { variables }, options),
		);
		if (result.name !== project || result.directSecrets || result.plainVariables) throw projectError();
		return result;
	} catch {
		throw projectError();
	}
}

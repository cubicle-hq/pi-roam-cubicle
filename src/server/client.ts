// Cubicle SDK client factory (injectable for tests).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Cubicle, type CubicleOptions } from "@cubicle-hq/sdk";
import { PROD_API_URL } from "../shared/controller.ts";

/** Minimal subset of the Cubicle SDK used by this plugin (makes unit testing straightforward). */
export type CubicleClient = Pick<Cubicle, "me" | "boxes" | "snapshots" | "sshKeys" | "environments">;

/** Factory creating a Cubicle client for a single operation. */
export type CubicleClientFactory = (options: CubicleOptions) => CubicleClient;

export { PROD_API_URL };

// A desktop Pi may start without the environment of the shell that configured it.
export function apiEndpoint(dir?: string) {
	let configured = process.env.CUBICLE_API_URL;
	if (configured === undefined && dir) {
		try {
			configured = readFileSync(join(dir, "api-url"), "utf8").trim();
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
	const url = new URL(configured ?? PROD_API_URL);
	if (url.username || url.password || url.search || url.hash || url.pathname !== "/")
		throw new Error("Use a Cubicle Controller origin without credentials, path, query or fragment.");
	if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))
		throw new Error("Cubicle requires an HTTPS API endpoint.");
	return url.origin;
}

/** The coordinator supplies the same Controller URL for SDK and approval requests. */
export const defaultClientFactory: CubicleClientFactory = (options) => new Cubicle(options);

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { listeningPorts } from "../src/server/listening-ports.ts";

it(
	"returns only listening TCP ports, sorted and deduplicated across IPv4 and IPv6",
	{ skip: process.platform === "win32" },
	async () => {
		const cwd = mkdtempSync(join(tmpdir(), "cubicle-ports-"));
		try {
			writeFileSync(
				join(cwd, "tcp"),
				"sl local_address rem_address st\n0: 00000000:1F40 00000000:0000 0A\n1: 0100007F:C123 0100007F:01BB 01\n",
			);
			writeFileSync(
				join(cwd, "tcp6"),
				"0: 00000000000000000000000000000000:1F40 00000000000000000000000000000000:0000 0A\n1: 00000000000000000000000000000000:0BB8 00000000000000000000000000000000:0000 0A\n",
			);
			const ports = await listeningPorts(
				{
					exec: async (command, options, ctx) => {
						assert.ok(Array.isArray(command));
						const output = execFileSync(command[0], [command[1], command[2].replaceAll("/proc/net/", "./")], {
							cwd,
							encoding: "utf8",
						});
						for (const part of [output.slice(0, 2), output.slice(2)])
							options?.onOutput?.(part, ctx, { stream: "stdout" });
						return { ok: true, value: { exitCode: 0 } };
					},
				},
				BACKGROUND_CONTEXT,
			);
			assert.deepEqual(ports, [3000, 8000]);
		} finally {
			rmSync(cwd, { recursive: true, force: true });
		}
	},
);

// `CubicleProject` kind on the server: a Box-per-chat project's settings, kept in the store so they survive a restart,
// and the build of its project snapshot (TDD D10). Not the Environments that `projects.ts` publishes.

import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
	type Ctx,
	contribute,
	type FacetHost,
	invalid,
	lit,
	method,
	nul,
	obj,
	type PiRoamPrincipal,
	pluginPathOf,
	reportError,
	str,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime, thingServer } from "@earendil-works/pi-roam/v1/server";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import {
	BoxCleanupPaths,
	BoxEgressHosts,
	type BoxService,
	BoxServices,
	type BoxSetupStep,
	BoxSetupSteps,
} from "../contract.server.ts";
import { CubicleProject, CubicleProjectId, type ProjectBuild, type ProjectSettings } from "../contract.ts";
import { boxesPlugin } from "../plugin.ts";
import { fits, messageOf } from "../shared/fits.ts";
import { CubicleAccess } from "./access.ts";
import { boxOptions, cubicleApi, snapshotQuota } from "./api.ts";
import type { CubicleClient } from "./client.ts";
import { handProjectToken, pemOf, projectHead } from "./github.ts";
import { installResume, installServices, removePaths, run, setupState, startSetup } from "./on-box.ts";
import type { BoxRunner } from "./runner.ts";
import { parseServices, quoted, readServicesFile, type Service, serviceName } from "./services.ts";
import { CubicleStore } from "./store.ts";

const BuildArgs = obj({ thing: CubicleProjectId, id: str() });

/** One build of a project. Pi Roam keeps it across a restart and runs it again, so it carries on at its saved phase. */
const BuildRun = boxesPlugin.job("build", { version: 1, args: BuildArgs, result: nul(), persist: { resume: "rerun" } });

/** Runs builds outside the call that asked; the server holds it from its start, so cut-off builds resume. */
export const ProjectBuilds = boxesPlugin.local("builds", {
	version: 1,
	params: {},
	members: {
		start: method(BuildArgs, nul()),
		/** Cleans up after a deleted project; throws while a Box made for it remains, so Pi Roam tries again. */
		forget: method(obj({ thing: CubicleProjectId }), nul()),
	},
});

/** Serves the `CubicleProject` kind on `host`, and the builds it starts. */
export function serveProject(host: FacetHost<PiRoamPrincipal>): void {
	thingServer(host, CubicleProject, {
		implement: ({ thing, self }) => {
			const store = self.get(CubicleStore, {});
			const builds = self.get(ProjectBuilds, {});
			const secrets = self.get(Secrets, {});
			const value = store.projects.at(thing);
			const api = cubicleApi(self);
			const runtime = self.registry(ServerRuntime);
			const egressHosts = self.registry(BoxEgressHosts);

			const withRepo = async (ctx: Ctx) => {
				const project = await store.projects.get(thing, ctx);

				if (!project?.repo) {
					throw invalid("args", "cubicle: set the project's repository first");
				}

				return project;
			};

			const startBuild = (ctx: Ctx) => builds.start({ thing, id: randomUUID() }, ctx);

			return {
				settings: () => value,
				change: (change, ctx) => store.setProject({ thing, change }, ctx),
				setGithubKey: async ({ privateKey }, ctx) => {
					const replaced = (await store.projects.get(thing, ctx))?.githubKey;
					const value = new TextEncoder().encode(pemOf(privateKey));
					await store.setProject({ thing, change: {}, githubKey: await secrets.put({ thing, value }, ctx) }, ctx);

					if (replaced) {
						await secrets.remove({ thing, token: replaced }, ctx);
					}

					return null;
				},
				snapshotQuota: (_args, ctx) =>
					api.withCubicle(ctx, (client, account) => snapshotQuota(client, account.org)),
				boxOptions: (_args, ctx) => api.withCubicle(ctx, (client, account) => boxOptions(client, account.org)),
				pluginHosts: async () =>
					titled(runtime.value, egressHosts.value).map(({ title, hosts }) => ({ title, hosts: [...hosts] })),
				build: async (_args, ctx) => {
					await withRepo(ctx);

					return startBuild(ctx);
				},
				checkBranch: async (_args, ctx) => {
					const project = await withRepo(ctx);
					const readHead = () => projectHead({ secrets, thing, project }, ctx);

					const start = async () => {
						await startBuild(ctx);
					};

					return checkBranch({ build: project.build, readHead, start });
				},
			};
		},
		deleted: async (thing, ctx) => {
			await (await ctx.get(ProjectBuilds, {})).forget({ thing }, ctx);
		},
	});

	host.serve(ProjectBuilds, (_params, self) => {
		const store = self.get(CubicleStore, {});
		const secrets = self.get(Secrets, {});
		const api = cubicleApi(self);
		const runtime = self.registry(ServerRuntime);
		const services = self.registry(BoxServices);
		const setupSteps = self.registry(BoxSetupSteps);
		const cleanupPaths = self.registry(BoxCleanupPaths);
		// CubicleAccess holds the wake gate that admits a sign-in's build jobs over SSH, so it serves before a build resumes.
		self.get(CubicleAccess, {});

		const job = self.job(BuildRun, {
			run: async ({ thing, id }, ctx) => {
				const saved = await store.projects.get(thing, ctx);

				if (!saved) {
					return null;
				}

				const save = async (build: ProjectBuild, snapshot?: string) => {
					await store.setBuild({ thing, build, snapshot }, ctx);
				};

				// A rerun carries on with its own build; a new run starts one.
				const rerun = saved.build.id === id;

				const build: ProjectBuild = rerun
					? saved.build
					: { phase: "making", id, builder: "", snapshot: "", log: "" };

				if (!rerun) {
					await save(build);
				}

				const installId = await store.installId({}, ctx);
				const labels = { "pi-roam": "true", "pi-roam-made": installId, "pi-roam-project": thing };
				const name = `pi-roam-${thing}`;

				const plugins = {
					pluginServices: titled(runtime.value, services.value),
					setupSteps: titled(runtime.value, setupSteps.value),
					cleanupPaths: titled(runtime.value, cleanupPaths.value),
				};

				const signal = ctx.abortSignal;
				await api
					.withRunner(ctx, (runner, client) => {
						const prepare = (boxId: string) =>
							handProjectToken({ runner, secrets, thing, project: saved }, boxId, ctx);

						const job = { client, project: saved, build, snapshot: saved.snapshot, save, labels, name, prepare };

						return buildProject({ ...job, ...plugins, runner, signal });
					})
					.catch(async (error: Error) => {
						// The server stopping cuts the build off; the rerun after its start carries on.
						if (signal?.aborted) {
							throw error;
						}

						await save({ ...build, phase: "failed", log: error.message });
					});

				return null;
			},
		});

		// A start for a project whose build still runs joins that build.
		return {
			start: async (args, ctx) => {
				await job.start(args, ctx, { key: args.thing });

				return null;
			},
			forget: async ({ thing }, ctx) => {
				const project = await store.projects.get(thing, ctx);

				// Its settings are gone already, so there is nothing left to clean up.
				if (!project) {
					return null;
				}

				const records = await Promise.all((await store.madeOf({}, ctx)).map((key) => store.made.get(key, ctx)));
				const boxesLeft = records.filter((made) => made?.project === thing && made.boxId !== "").length;
				const signal = ctx.abortSignal;
				await api.withCubicle(ctx, (client) => forgetProject({ client, project, boxesLeft, signal }));
				await store.clearProject({ thing }, ctx);

				return null;
			},
		};
	});
	// Holds the builds from the server's start, so a cut-off build resumes before anyone opens its project.
	contribute(host, boxesPlugin.id("resume-builds"), (self) => void self.get(ProjectBuilds, {}));
}

/** `rows` with each plugin's manifest title in place of its source path, which registry rows name it by (R2.17). */
function titled<Row extends { plugin: string }>(runtime: ServerRuntime, rows: readonly Row[]) {
	return rows.map(({ plugin, ...rest }) => {
		const title = runtime.plugins.rows().byPath(pluginPathOf({ plugin }))?.manifest?.title;

		return { ...rest, title: title ?? plugin };
	});
}

/** Whether `path` is absolute, below `/` and free of `.` and `..`, so removing it removes only what it names. */
const isCleanupPath = (path: string) =>
	/^\/[^/]/.test(path) && !path.split("/").some((part) => part === "." || part === "..");

const repoFolder = "/home/cubicle/repo";

const setupLimitSeconds = 30 * 60;

const builderDeleteLimitMs = 2 * 60_000;

const logLimit = 8000;

// Clones github.com/$1 at branch $2, or its default branch when $2 is "", prints the commit it got, then runs
// .agents/setup if the repo has one. The build sets $1 and $2 at its top.
const cloneAndSetup = `set -e
rm -rf ${repoFolder}
git clone --depth 1 \${2:+--branch "$2"} "https://github.com/$1.git" ${repoFolder}
cd ${repoFolder}
echo "Head: $(git rev-parse HEAD)"
if [ -e .agents/setup ]; then chmod +x .agents/setup; ./.agents/setup; fi`;

/** What a build needs: what to build, the build so far, where to save each phase, and how to label and name. */
export type BuildJob = {
	client: CubicleClient;
	/** Runs the clone, setup and installs on the builder. */
	runner: BoxRunner;
	project: Pick<ProjectSettings, "repo" | "branch" | "size" | "image">;
	build: ProjectBuild;
	/** The project snapshot chat Boxes start from now; a ready build deletes it. */
	snapshot: string;
	/** Saves the build, and the new project snapshot once the build is ready. */
	save: (build: ProjectBuild, snapshot?: string) => Promise<void>;
	labels: Record<string, string>;
	name: string;
	/** Other plugins' services, by plugin title; each runs beside the repo's unless the repo has one of its name. */
	pluginServices?: { title: string; services: readonly BoxService[] }[];
	/** Other plugins' setup steps, by plugin title; they run after the repo's .agents/setup, in the same unit. */
	setupSteps?: { title: string; steps: readonly BoxSetupStep[] }[];
	/** Other plugins' cleanup paths, by plugin title; the build removes them just before the snapshot. */
	cleanupPaths?: { title: string; paths: readonly string[] }[];
	/** Readies the builder before the clone, such as handing it the git token. */
	prepare?: (builderId: string) => Promise<void>;
	/** How long to wait between tries to delete the builder while Cubicle still uploads its snapshot (R1.18). */
	retryMs?: number;
	/** How long to wait between reads of the running setup. */
	pollMs?: number;
	/** Stops the build where it is, cleaning nothing up, so that a rerun carries on. */
	signal?: AbortSignal | undefined;
};

/** Runs `build` from its saved phase until it is ready or failed, so a build a restart cut off carries on. */
export async function buildProject(job: BuildJob) {
	const { client, runner, project, snapshot, save, labels, name, prepare, retryMs = 4000, signal } = job;
	const { pollMs = 5000 } = job;
	let { build } = job;
	// How the build ends if it throws: a setup that exits non-zero is the repo's to fix, not the build's.
	let failed: "setupFailed" | "failed" = "failed";

	const step = (change: Partial<ProjectBuild>, newSnapshot?: string) => {
		build = { ...build, ...change };

		return save(build, newSnapshot);
	};

	try {
		for (;;) {
			if (build.phase === "making") {
				const params = { size: project.size, labels, baseImage: project.image || undefined };
				const builder = await client.boxes.create(params, { idempotencyKey: `pi-roam-build-${build.id}` });
				await step({ phase: "setup", builder: builder.id });
			} else if (build.phase === "setup") {
				await prepare?.(build.builder);
				const unit = `cubicle-pi-setup-${build.id}.service`;
				const read = () => setupState(runner, build.builder, unit);
				let setup = await read();

				// A rerun after a Pi restart finds the unit it started, and reads it instead of running setup twice.
				if (!setup.started) {
					const steps = (job.setupSteps ?? []).flatMap(({ title, steps: theirs }) =>
						theirs.map(
							({ name, script }) =>
								`echo ${quoted(`Setup step ${name} from ${title}.`)}\nsh -ec ${quoted(script)}`,
						),
					);

					const script = [
						`set -- ${quoted(project.repo)} ${quoted(project.branch)}`,
						cloneAndSetup,
						...steps,
					].join("\n");
					await startSetup(runner, build.builder, unit, script, setupLimitSeconds);
					setup = await read();
				}

				// While setup runs, the build log follows the unit's journal.
				for (;;) {
					const log = setup.log.slice(-logLimit);

					if (log !== build.log || setup.head !== build.head) {
						await step({ log, head: setup.head });
					}

					if (!setup.running) {
						break;
					}

					await sleep(pollMs, undefined, { signal });
					setup = await read();
				}

				if (!setup.passed) {
					failed = "setupFailed";
					const limit = `Setup ran past ${setupLimitSeconds / 60} minutes.`;
					throw new Error(setup.timedOut ? limit : `Setup exited with code ${setup.exitCode}.`);
				}

				// The snapshot keeps the unit, so every Box made from it runs .agents/resume when it boots.
				await installResume(runner, build.builder);
				// The repo's services, then other plugins' whose names are free.
				const servicesFile = await run(runner, build.builder, ["sh", "-c", readServicesFile], 30);
				const repoServices = servicesFile.log.trim() === "" ? undefined : parseServices(servicesFile.log);
				const services: Service[] = repoServices?.services ?? [];
				const notes: string[] = [];

				if (repoServices) {
					const names = services.map(({ name }) => name).join(", ") || "none for Linux";
					notes.push(
						`Services from .amp/services.yaml: ${names}.`,
						...repoServices.skipped.map((line) => `Skipped ${line}.`),
					);
				}

				for (const { title, services: theirs } of job.pluginServices ?? []) {
					for (const { name, command } of theirs) {
						if (!serviceName.test(name) || services.some((each) => each.name === name)) {
							notes.push(`Skipped ${title}'s service ${name}: the name is taken or isn't a service name.`);
						} else {
							services.push({ name, command, cwd: "", port: undefined, env: {} });
							notes.push(`Service ${name} from ${title}.`);
						}
					}
				}

				// Enabled, not started: every Box made from the snapshot starts them when it boots.
				if (repoServices || services.length > 0) {
					await installServices(runner, build.builder, services);
				}

				for (const { title, paths } of job.cleanupPaths ?? []) {
					const removed: string[] = [];

					for (const path of paths) {
						if (isCleanupPath(path)) {
							removed.push(path);
						} else {
							notes.push(
								`Skipped ${title}'s cleanup path ${path}: it isn't an absolute path without . or .. in it.`,
							);
						}
					}

					if (removed.length > 0) {
						await removePaths(runner, build.builder, removed);
						notes.push(`Removed ${title}'s cleanup paths: ${removed.join(", ")}.`);
					}
				}

				if (notes.length > 0) {
					await step({ log: `${build.log}\n${notes.map((note) => `${note}\n`).join("")}`.slice(-logLimit) });
				}

				await step({ phase: "snapshotting" });
			} else if (build.phase === "snapshotting") {
				const options = { includeMemory: false, idempotencyKey: `pi-roam-snapshot-${build.id}` };
				const made = await client.boxes.snapshot(build.builder, name, options);
				await step({ phase: "deleting", snapshot: made.id });
			} else if (build.phase === "deleting") {
				await deleteBuilder(client, build.builder, retryMs, signal);
				await step({ phase: "ready", builder: "", snapshot }, build.snapshot);
			} else {
				break;
			}
		}
	} catch (error) {
		if (signal?.aborted) {
			throw error;
		}

		// Leave nothing behind but the snapshot chat Boxes use now.
		if (build.builder !== "") {
			await client.boxes.delete(build.builder).catch(unlessNotFound);
		}

		if (build.phase === "deleting") {
			await client.snapshots.delete(build.snapshot).catch(unlessNotFound);
		}

		return step({ phase: failed, builder: "", log: `${build.log}${messageOf(error)}`.slice(-logLimit) });
	}

	// The build stays ready if this fails: the replaced snapshot keeps its quota slot, and the log names it.
	if (build.phase === "ready" && build.snapshot !== "") {
		try {
			await client.snapshots.delete(build.snapshot).catch(unlessNotFound);
			await step({ snapshot: "" });
		} catch (error) {
			const left = `\nThe replaced snapshot ${build.snapshot} is left: ${messageOf(error)}`;
			await step({ log: `${build.log}${left}`.slice(-logLimit) });
		}
	}
}

type Forget = {
	client: CubicleClient;
	project: Pick<ProjectSettings, "snapshot" | "environment">;
	/** How many Boxes made for the project Cubicle may still hold. */
	boxesLeft: number;
	signal?: AbortSignal | undefined;
};

/**
 * Deletes a deleted project's snapshot, then its Environment once no Box made for it remains (R2.36); until then it
 * throws, and Pi Roam runs the deleted hook again. Safe to repeat: what's gone already passes. An Environment this
 * connection may not delete is left and reported, since asking again can't grant environments:write.
 */
export async function forgetProject({ client, project, boxesLeft, signal }: Forget) {
	const { snapshot, environment } = project;

	if (snapshot !== "") {
		await client.snapshots.delete(snapshot, { signal }).catch(unlessNotFound);
	}

	if (environment === "") {
		return;
	}

	if (boxesLeft > 0) {
		throw new Error(`cubicle: Environment ${environment} waits for ${boxesLeft} Boxes to go`);
	}

	await client.environments.delete(environment, { signal }).catch((cause: unknown) => {
		if (!fits(PermissionRefusal, cause)) {
			return unlessNotFound(cause);
		}

		reportError(`cubicle: leaving Environment ${environment} of a deleted project`, cause);
	});
}

type CheckBranch = { build: ProjectBuild; readHead: () => Promise<string>; start: () => Promise<void> };

/** Starts a build if the branch head isn't the commit the last build cloned; answers whether it did. */
export async function checkBranch({ build, readHead, start }: CheckBranch) {
	const moved = (await readHead()) !== build.head;

	if (moved) {
		await start();
	}

	return { moved };
}

/** Deletes the builder, trying again every `retryMs` for up to 2 minutes while Cubicle refuses. */
async function deleteBuilder(client: CubicleClient, builder: string, retryMs: number, signal?: AbortSignal) {
	for (let waited = 0; ; waited += retryMs) {
		try {
			return await client.boxes.delete(builder);
		} catch (error) {
			if (waited >= builderDeleteLimitMs) {
				throw error;
			}

			await sleep(retryMs, undefined, { signal });
		}
	}
}

/** The SDK's refusals: one for want of a permission, and a 404. */
const PermissionRefusal = obj({ name: lit("CubicleApiError"), code: lit("insufficient_permission") }, { open: true });

const NotFound = obj({ name: lit("CubicleApiError"), status: lit(404) }, { open: true });

/** A `catch` that lets a 404 pass: what it deleted is gone already. */
const unlessNotFound = (cause: unknown) => {
	if (!fits(NotFound, cause)) {
		throw cause;
	}
};

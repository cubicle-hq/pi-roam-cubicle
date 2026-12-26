// Build an installable Git tree without changing the checkout or moving any branch.
// Roam runs npm for every plugin with a package.json, even with no dependencies.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sdk from "../node_modules/@cubicle-hq/sdk/package.json" with { type: "json" };
import pkg from "../package.json" with { type: "json" };
import manifest from "../plugin.json" with { type: "json" };

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const branch = git("branch", "--show-current");
const candidate = process.argv.includes("--candidate") && branch && !["main", "desktop"].includes(branch);
if ((branch !== "develop" && !candidate) || git("status", "--porcelain")) {
	throw new Error("Run from clean develop or use --candidate on a clean feature branch");
}
if (pkg.version !== manifest.version || sdk.version !== pkg.dependencies["@cubicle-hq/sdk"]) {
	throw new Error("Check plugin version and installed SDK against package.json");
}
const source = git("rev-parse", "HEAD");
const main = git("rev-parse", "origin/main");
const desktop = git("rev-parse", "origin/desktop");
const dir = mkdtempSync(join(tmpdir(), "cubicle-git-"));
try {
	const root = join(dir, "release");
	mkdirSync(root);
	const files = ["src", "docs", "CHANGELOG.md", "LICENSE", "plugin.json"];
	for (const file of files) cpSync(file, join(root, file), { recursive: true });

	const server = join(root, "src/server");
	const vendor = join(server, "sdk");
	mkdirSync(vendor);
	const dist = "node_modules/@cubicle-hq/sdk/dist/src";
	for (const file of readdirSync(dist).filter((name) => name.endsWith(".js"))) {
		const js = readFileSync(join(dist, file), "utf8").replace(/^\/\/# sourceMappingURL=.*$/gm, "");
		writeFileSync(join(vendor, file), js);
	}
	writeFileSync(
		join(vendor, "README.md"),
		`Cubicle SDK ${sdk.version} from @cubicle-hq/sdk (dist/src). Source map comments omitted.\n`,
	);
	for (const name of readdirSync(server).filter((name) => name.endsWith(".ts"))) {
		const file = join(server, name);
		writeFileSync(file, readFileSync(file, "utf8").replaceAll('"@cubicle-hq/sdk"', '"./sdk/index.js"'));
	}

	// Direct Git installs have no npm step. Keep noVNC's CommonJS modules and notices together.
	const client = "node_modules/@novnc/novnc";
	const { version } = JSON.parse(readFileSync(join(client, "package.json"), "utf8"));
	if (version !== pkg.dependencies["@novnc/novnc"]) throw new Error("Check installed noVNC version");
	const web = join(root, "src/web");
	const novnc = join(web, "novnc");
	mkdirSync(novnc);
	for (const name of ["lib", "AUTHORS", "LICENSE.txt"]) {
		cpSync(join(client, name), join(novnc, name), { recursive: true });
	}
	for (const name of readdirSync(join(client, "docs")).filter((name) => name.startsWith("LICENSE."))) {
		cpSync(join(client, "docs", name), join(novnc, name));
	}
	writeFileSync(
		join(novnc, "README.md"),
		`noVNC ${version} from @novnc/novnc. Source https://github.com/novnc/noVNC/tree/v${version}\n`,
	);
	const viewer = join(web, "desktop.tsx");
	writeFileSync(viewer, readFileSync(viewer, "utf8").replace('"@novnc/novnc/lib/rfb.js"', '"./novnc/lib/rfb.js"'));
	rmSync(join(web, "novnc.d.ts"));

	// Pin Git installs to the same screenshots before the npm release tag exists.
	const base = `https://raw.githubusercontent.com/cubicle-hq/pi-roam-cubicle/${source}/docs/`;
	const facet = join(root, "src/server.ts");
	const policy = readFileSync(facet, "utf8").replace(`v\${manifest.version}/docs`, `${source}/docs`);
	if (!policy.includes(base.slice(0, -1))) throw new Error("Check Git screenshot policy");
	writeFileSync(facet, policy);
	writeFileSync(
		join(root, "README.md"),
		readFileSync("README.md", "utf8")
			.replaceAll("](docs/guide.md", `](https://github.com/cubicle-hq/pi-roam-cubicle/blob/${source}/docs/guide.md`)
			.replaceAll('srcset="docs/', `srcset="${base}`)
			.replaceAll("](docs/", `](${base}`),
	);
	const workflow = ".github/workflows/publish.yml";
	mkdirSync(join(root, ".github/workflows"), { recursive: true });
	writeFileSync(join(root, ".github/release-version"), `${pkg.version}\n`);
	const yaml = readFileSync(workflow, "utf8");
	const line = "          persist-credentials: false";
	if (!yaml.includes(line)) throw new Error("Check release workflow checkout");
	writeFileSync(join(root, workflow), yaml.replace(line, `${line}\n          ref: ${source}`));

	// Keep both public histories fast-forwardable on the first shared release.
	const parents = [...new Set([main, source, desktop])].flatMap((sha) => ["-p", sha]);
	process.env.GIT_INDEX_FILE = join(dir, "index");
	git("--work-tree", root, "add", "--", ...files, workflow, ".github/release-version", "README.md");
	const tree = git("write-tree");
	console.log(
		git("commit-tree", tree, ...parents, "-m", `Ship Cubicle ${pkg.version} with the SDK for direct Git installs`),
	);
} finally {
	rmSync(dir, { recursive: true, force: true });
}

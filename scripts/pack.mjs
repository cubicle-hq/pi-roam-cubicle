// Pi Roam installs the extracted package as a project. npm resolves even omitted
// dev dependencies there, so exclude the local Pi Roam release from the archive.
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pkg from "../package.json" with { type: "json" };
import manifest from "../plugin.json" with { type: "json" };

if (pkg.version !== manifest.version) throw new Error("Plugin and npm versions must match");
const dir = mkdtempSync(join(tmpdir(), "cubicle-release-"));
try {
	const release = { ...pkg };
	delete release.devDependencies;
	delete release.overrides;
	delete release.scripts;
	writeFileSync(join(dir, "package.json"), JSON.stringify(release, null, 2));
	cpSync("src", join(dir, "src"), { recursive: true });
	for (const file of ["plugin.json", "CHANGELOG.md", "LICENSE"]) {
		copyFileSync(file, join(dir, file));
	}
	// npm renders README images outside the repository. Keep local copies in the tarball too.
	cpSync("docs", join(dir, "docs"), { recursive: true });
	const readme = readFileSync("README.md", "utf8")
		.replaceAll(
			"](docs/guide.md",
			`](https://github.com/cubicle-hq/pi-roam-cubicle/blob/v${pkg.version}/docs/guide.md`,
		)
		.replace(/docs\/[\w-]+\.(?:png|webp)/g, (image) => {
			return `https://raw.githubusercontent.com/cubicle-hq/pi-roam-cubicle/v${pkg.version}/${image}`;
		});
	writeFileSync(join(dir, "README.md"), readme);
	execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", process.cwd()], {
		cwd: dir,
		stdio: "inherit",
	});
} finally {
	rmSync(dir, { recursive: true, force: true });
}

// Pi Roam builds linked folders on apply. Keep saves during a build queued.
import { execFile } from "node:child_process";
import { watch } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const root = join(import.meta.dirname, "..");
const cli = join(root, "node_modules/@earendil-works/pi-roam/dist/pi-roam.js");
const run = promisify(execFile);
const pis = new Set(process.argv.length > 2 ? process.argv.slice(2) : ["default"]);

async function apply(pi) {
	const command = async (...args) => (await run(process.execPath, [cli, ...args, "--pi", pi], { cwd: root })).stdout;
	try {
		const { sources } = JSON.parse(await command("plugin", "sources", "--json"));
		if (
			!sources.some(
				(s) => s.running?.kind === "dir" && s.running.path === root && s.plugins.includes("cubicle.boxes"),
			)
		) {
			console.error(`[${pi}] Skipping. Install this checkout as a local plugin first.`);
			return;
		}
		console.log(`[${pi}] ${(await command("apply")).trim()}`);
	} catch (error) {
		console.error(`[${pi}] ${error.stderr || error.stdout || error.message}`);
	}
}

let timer;
let builds = Promise.resolve();
function schedule() {
	clearTimeout(timer);
	timer = setTimeout(() => {
		builds = builds.then(() => Promise.all([...pis].map(apply)));
	}, 400);
}

watch(join(root, "src"), { recursive: true }, schedule);
watch(root, (_event, file) => {
	if (file === "plugin.json" || file === "package.json" || file === "package-lock.json") schedule();
});
console.log("Watching", root, "for", ...pis);
schedule();

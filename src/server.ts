// Server facet of `cubicle.boxes`:
// serves the store, coordinator, CubicleAccount, CubicleBox & CubicleProject kinds, worker targets, chats' Boxes, the pause loop,
// other plugins' Box hooks,
// `MachineHosts` connector (SSH Gateway + pi-env), and `ForwardCarriers` (Cubicle Previews).

import { join } from "node:path";
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { Http, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { MachineHosts } from "@earendil-works/pi-roam/v1/server/environments";
import manifest from "../plugin.json" with { type: "json" };
import { boxesPlugin } from "./plugin.ts";
import { type AccessHooks, CubicleAccess, serveAccess } from "./server/access.ts";
import { serveAccount } from "./server/account.ts";
import { serveBox } from "./server/box.ts";
import { serveChats } from "./server/chats.ts";
import { apiEndpoint } from "./server/client.ts";
import { cubicleConnector } from "./server/connector.ts";
import { serveCubicleForwards } from "./server/forwards.ts";
import { serveHooks } from "./server/hooks.ts";
import { serveLoop } from "./server/loop.ts";
import { servePreview } from "./server/preview.ts";
import { serveProject } from "./server/project.ts";
import { serveStore } from "./server/store.ts";
import { serveTargets } from "./server/targets.ts";

// Pi Roam renders the npm README in its own page. Allow only the screenshots for this release.
const docs = `https://raw.githubusercontent.com/cubicle-hq/pi-roam-cubicle/v${manifest.version}/docs`;
const CUBICLE_CSP: Readonly<Record<string, readonly string[]>> = {
	"img-src": ["live-preview", "auth", "account", "box", "ports", "actions", "projects"].flatMap((name) => [
		`${docs}/${name}.webp`,
		`${docs}/${name}-dark.webp`,
	]),
	"frame-src": ["https://*.cubiclebox.sh"],
};

/** Builds the server facet (accepts injectable hooks for tests). */
export function cubicleServer(hooks?: AccessHooks) {
	return defineFacet((host) => {
		serveStore(host);
		serveAccess(host, hooks);
		serveAccount(host);
		serveBox(host);
		servePreview(host);
		serveProject(host);
		serveTargets(host);
		serveChats(host);
		serveLoop(host);
		serveHooks(host);
		contribute(host, boxesPlugin.id("preview-csp"), (self) => {
			const endpoint = apiEndpoint(join(self.registry(ServerRuntime).value.dataDir, "cubicle"));
			const csp = endpoint.startsWith("https://")
				? { ...CUBICLE_CSP, "connect-src": [`${endpoint.replace(/^https:/, "wss:")}/private/desktop/`] }
				: CUBICLE_CSP;
			self.contribute(Http, { csp, routes: {} });
		});
		contribute(host, boxesPlugin.id("connector"), (self) => {
			self.contribute(MachineHosts, cubicleConnector(self.get(CubicleAccess, {})));
		});
		contribute(host, boxesPlugin.id("forwards"), (self) => {
			serveCubicleForwards(self);
		});
	});
}

export default cubicleServer();

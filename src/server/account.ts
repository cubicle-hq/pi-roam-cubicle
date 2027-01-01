// `CubicleAccount` kind on the server (`thingServer`): seeded at Global, stores API key in `pi.secrets`.

import { callerKeyOf, type FacetHost, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { OwnerAccess, thingServer } from "@earendil-works/pi-roam/v1/server";
import { CubicleAccount } from "../contract.ts";
import { CubicleAccess, gatewayFingerprintOf } from "./access.ts";
import { CubicleStore } from "./store.ts";

/** Serves the `CubicleAccount` kind on `host`. */
export function serveAccount(host: FacetHost<PiRoamPrincipal>): void {
	thingServer(host, CubicleAccount, {
		implement: ({ thing, self, caller }) => {
			const { owner } = self.get(OwnerAccess, { callerKey: callerKeyOf(caller) });
			const requireOwner = () => {
				if (!owner.value) throw new Error("Only the Pi owner can manage proxy projects.");
			};
			const requireOwnerOrServer = () => {
				if (caller.kind !== "server" && !owner.value)
					throw new Error("Only the Pi owner can manage proxy projects.");
			};
			const store = self.get(CubicleStore, {});
			const access = self.get(CubicleAccess, {});
			const value = store.accounts.at(thing);
			const problem = access.accountProblems.at(thing);
			return {
				secretOwner: () => owner,
				secretExpiry: () => self.derive([value], ([stored]) => stored.managed?.writer?.expiresAt ?? ""),
				sources: (_args, ctx) => {
					requireOwnerOrServer();
					return access.sources({}, ctx);
				},
				publish: (args, ctx) => {
					requireOwnerOrServer();
					return access.publish({ account: thing, args }, ctx);
				},
				authorizeSecrets: (_args, ctx) => {
					requireOwner();
					return access.authorizeSecrets({ account: thing }, ctx);
				},
				revokeSecrets: (_args, ctx) => {
					requireOwner();
					return access.revokeSecrets({ account: thing }, ctx);
				},
				managedFingerprint: () => self.derive([value], ([stored]) => stored.managed?.fingerprint ?? ""),
				expiresAt: () => self.derive([value], ([stored]) => stored.managed?.expiresAt ?? ""),
				beginConnect: (args, ctx) => access.beginConnect({ account: thing, args }, ctx),
				pollConnect: (args, ctx) => access.pollConnect({ account: thing, args }, ctx),
				rotateKey: (_args, ctx) => access.rotateKey({ account: thing }, ctx),
				checkConnection: (_args, ctx) => access.checkConnection({ account: thing }, ctx),
				controllerUrl: () => access.controllerUrl,
				configured: () => self.derive([value], ([stored]) => stored.apiKeyToken !== ""),
				org: () => self.derive([value], ([stored]) => stored.org),
				sshIdentityFile: () => self.derive([value], ([stored]) => stored.sshIdentityFile),
				defaultSize: () => self.derive([value], ([stored]) => stored.defaultSize),
				defaultBaseImage: () => self.derive([value], ([stored]) => stored.defaultBaseImage),
				gatewayFingerprint: () => self.derive([value], ([stored]) => gatewayFingerprintOf(stored.gatewayHostKeys)),
				problem: () => self.derive([problem], ([last]) => last.problem),
				configure: (args, ctx) => access.configureAccount({ account: thing, args }, ctx),
				disconnect: (_args, ctx) => access.disconnectAccount({ account: thing }, ctx),
				listEnvironments: (_args, ctx) => access.listEnvironments({ account: thing }, ctx),
				changeRemoteBox: (args, ctx) => access.changeRemoteBox({ account: thing, args }, ctx),
				listRemoteBoxes: (_args, ctx) => access.listRemoteBoxes({ account: thing }, ctx),
				clearGatewayTrust: (_args, ctx) => access.clearGatewayTrust({ account: thing }, ctx),
			};
		},
		making: async ({ thing }, ctx) => {
			const store = await ctx.get(CubicleStore, {});
			await store.setActiveAccount({ account: thing }, ctx);
		},
		deleted: async (thing, ctx) => {
			const access = await ctx.get(CubicleAccess, {});
			await access.disconnectAccount({ account: thing }, ctx);
			const store = await ctx.get(CubicleStore, {});
			await store.clearAccount({ thing }, ctx);
		},
	});
}

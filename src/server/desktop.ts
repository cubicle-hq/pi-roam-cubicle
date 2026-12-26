import type { DesktopInfo } from "../contract.ts";
import { desktopEligible } from "../shared/desktop.ts";

// Only the single-use relay URL leaves the Pi. Never forward the installation key on redirects.
export async function desktopSocket(
	endpoint: string,
	apiKey: string,
	info: DesktopInfo,
	signal: AbortSignal | undefined,
	request = fetch,
) {
	if (!info.managed || !desktopEligible(info.image) || info.state !== "running")
		throw new Error("Choose a running desktop Box on a managed Pi Roam connection.");
	if (!endpoint.startsWith("https://")) throw new Error("The desktop requires a secure Cubicle controller.");
	const response = await request(`${endpoint}/private/boxes/${encodeURIComponent(info.id)}/desktop`, {
		method: "POST",
		redirect: "error",
		signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
		headers: { authorization: `Bearer ${apiKey}` },
	});
	if (response.status === 401 || response.status === 403) return null;
	if (!response.ok) throw new Error("Cubicle could not open this desktop.");
	const { id, ticket } = (await response.json()) as { id: string; ticket: string };
	if (!/^[a-f0-9-]{36}$/.test(id) || typeof ticket !== "string" || !ticket) throw new Error("Invalid desktop ticket.");
	const socket = new URL(`/private/desktop/${id}/ws`, endpoint);
	socket.protocol = "wss:";
	socket.searchParams.set("ticket", ticket);
	return socket.href;
}

/** The auth URL stays inside the iframe. A navigation report is local to this
 * viewer, never persisted to the shared preview or used as a new frame src. */
export function previewLink(url: string, path?: string, parent?: string) {
	if (!url) return "";
	const link = new URL(url);
	if (link.pathname !== "/_cubicle/auth") {
		if (!path || !/^\/(?![/\\])/.test(path)) return url;
		const target = new URL(path, link.origin);
		return target.origin === link.origin ? target.href : url;
	}
	if (parent) link.searchParams.set("roam", parent);
	if (path) {
		if (path === "/") link.searchParams.delete("next");
		else link.searchParams.set("next", path);
	}
	return link.href;
}

export function previewLocation(event: MessageEvent, frame: Window | null | undefined, url: string) {
	if (
		!frame ||
		event.source !== frame ||
		!url ||
		event.origin !== new URL(url).origin ||
		event.data?.type !== "cubicle.preview.path"
	)
		return;
	const path = event.data.path;
	if (typeof path !== "string" || !/^\/(?![/\\])[^\s\\]*$/.test(path) || path.length > 1024) return;
	const target = new URL(path, event.origin);
	if (target.origin !== event.origin || target.pathname.startsWith("/_cubicle/") || target.pathname.startsWith("//"))
		return;
	return path;
}

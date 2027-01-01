// The iframe is cross-origin. Read only the start of the HTML from the
// controller-issued preview, never forwarding its token to another origin.
export async function previewTitle(baseUrl: string, path: string, request = fetch): Promise<string> {
	try {
		const base = new URL(baseUrl);
		if (
			!/^https:\/\/[a-f0-9]{32}\.(?:staging\.)?cubiclebox\.sh$/.test(base.origin) ||
			base.pathname !== "/_cubicle/auth" ||
			!/^#cbp_[\w-]{43}$/.test(base.hash)
		)
			return "";
		const url = new URL(path, base.origin);
		if (url.origin !== base.origin || url.username || url.password || url.pathname.startsWith("/_cubicle/"))
			return "";
		const response = await request(url, {
			redirect: "error",
			signal: AbortSignal.timeout(3500),
			headers: { accept: "text/html", "X-Cubicle-Preview-Token": base.hash.slice(1) },
		});
		const reader = response.body?.getReader();
		if (!reader) return "";
		try {
			if (!response.ok || !/^text\/html\b/i.test(response.headers.get("content-type") ?? "")) return "";
			const decoder = new TextDecoder();
			let html = "";
			let remaining = 65536;
			while (remaining > 0) {
				const { done, value } = await reader.read();
				if (done) break;
				html += decoder.decode(value.subarray(0, remaining), { stream: true });
				remaining -= value.length;
				if (/<\/title\s*>|<\/head\s*>|<body\b/i.test(html)) break;
			}
			const title = /<title\b[^>]*>([^<]{1,2048})<\/title\s*>/i.exec(
				html.split(/<\/head\s*>|<body\b/i, 1)[0] ?? "",
			)?.[1];
			return title?.trim() ?? "";
		} finally {
			await reader.cancel();
		}
	} catch {
		// A missing title must never block the actual preview.
		return "";
	}
}

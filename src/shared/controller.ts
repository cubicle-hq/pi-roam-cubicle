/** Production Cubicle API base URL. */
export const PROD_API_URL = "https://api.cubicle.sh";

// Only link to a dashboard when the controller has a known matching origin.
export function boxDashboardUrl(controller: string | undefined, org: string, id: string) {
	const origin = controller?.replace(/\/+$/, "");
	const dashboard =
		origin === PROD_API_URL
			? "https://app.cubicle.sh"
			: origin && /^https:\/\/controller-staging\.tail[a-z0-9]+\.ts\.net$/.test(origin)
				? origin.replace("controller-staging.", "dashboard-staging.")
				: undefined;
	return dashboard ? `${dashboard}/boxes?${new URLSearchParams({ org, box: id })}` : undefined;
}

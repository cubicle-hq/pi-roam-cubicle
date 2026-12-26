// Live sharing: a preview's token opens the app without signing in until the port is opened again, which is how
// Stop sharing and a due share end it. The new token works, and the preview's bare address stays the same (R1.32).

import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { barePreviewUrl } from "../../src/server/preview.ts";
import { cubicle, liveLabels, runner } from "./live.ts";

const webPort = 8080;

// The server answers a few seconds after it starts; this polls up to a minute.
const polls = 12;

const pollMs = 5000;

const answered = 200;

const refused = 401;

// live.ts deletes this run's Boxes when the file ends.
test("given a shared preview, its token opens the app until the port is opened again; the address stays", async (t) => {
	const box = await cubicle.boxes.create({ size: "small", baseImage: "debian-cloud", labels: liveLabels });
	const web = ["systemd-run", "--unit=share-web", "python3", "-m", "http.server", String(webPort)];
	await runner.run(box.id, { argv: web, timeoutSeconds: 30, root: true });
	const previews = cubicle.boxes.previews(box.id);
	const shared = await previews.create(webPort);

	// With no cookie and no sign-in: what anyone holding the shared link has.
	const anonymousFetch = async (token: string) => {
		const headers = { "X-Cubicle-Preview-Token": token };

		return (await fetch(shared.url, { headers, signal: AbortSignal.timeout(pollMs) })).status;
	};

	let whileShared = await anonymousFetch(shared.token);

	for (let poll = 0; poll < polls && whileShared !== answered; poll++) {
		whileShared = await sleep(pollMs).then(() => anonymousFetch(shared.token));
	}

	const rotated = await previews.create(webPort);

	const seen = {
		whileShared,
		oldTokenAfterStop: await anonymousFetch(shared.token),
		newToken: await anonymousFetch(rotated.token),
		sameAddress: barePreviewUrl(shared.browserUrl, "/") === barePreviewUrl(rotated.browserUrl, "/"),
	};

	t.diagnostic(`${JSON.stringify(seen)} at ${shared.url}`);

	assert.deepEqual(seen, { whileShared: answered, oldTokenAfterStop: refused, newToken: answered, sameAddress: true });
});

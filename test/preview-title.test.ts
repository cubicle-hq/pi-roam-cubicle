import assert from "node:assert/strict";
import { it } from "node:test";
import { previewTitle } from "../src/server/preview-title.ts";

const origin = "https://0123456789abcdef0123456789abcdef.staging.cubiclebox.sh";
const token = `cbp_${"a".repeat(43)}`;
const base = `${origin}/_cubicle/auth#${token}`;
const html = (text: string) => new Response(text, { headers: { "content-type": "text/html; charset=utf-8" } });

it("reads the title for the requested preview path without following redirects", async () => {
	let seen: [string, RequestInit | undefined] | undefined;
	const title = await previewTitle(base, "/docs?q=test", async (url, init) => {
		seen = [String(url), init];
		return html("<head><title lang='en'> Getting started </title></head>");
	});
	assert.equal(title, "Getting started");
	assert.equal(seen?.[0], `${origin}/docs?q=test`);
	assert.equal(seen?.[1]?.redirect, "error");
	assert.equal(new Headers(seen?.[1]?.headers).get("X-Cubicle-Preview-Token"), token);
});

it("skips non-preview origins, off-site paths and internal endpoints", async () => {
	let calls = 0;
	const request = async () => {
		calls++;
		return html("");
	};
	for (const path of ["//example.org/", "/\\example.org/", "/_cubicle/session"])
		await previewTitle(base, path, request);
	await previewTitle(base.replace("cubiclebox.sh", "example.org"), "/", request);
	assert.equal(calls, 0);
});

it("falls back to the port for missing titles, large documents and failed requests", async () => {
	for (const page of [
		"<body><svg><title>icon</title></svg>",
		`${" ".repeat(65536)}<title>late</title>`,
		"<head></head>",
	])
		assert.equal(await previewTitle(base, "/", async () => html(page)), "");
	assert.equal(
		await previewTitle(base, "/", async () => {
			throw new Error("offline");
		}),
		"",
	);
});

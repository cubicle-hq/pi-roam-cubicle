import assert from "node:assert/strict";
import { it } from "node:test";
import { previewLink, previewLocation } from "../src/web/preview-navigation.ts";

const origin = "https://example.cubiclebox.sh";
const base = `${origin}/_cubicle/auth#fake`;
const parent = "http://127.0.0.1:8899";
it("opts in only inside Pi and opens the current route with the original credential", () => {
	const framed = new URL(previewLink(base, "/", parent));
	assert.equal(framed.searchParams.get("roam"), parent);
	const opened = new URL(previewLink(base, "/pricing/?plan=starter#cost"));
	assert.equal(opened.searchParams.get("roam"), null);
	assert.equal(opened.searchParams.get("next"), "/pricing/?plan=starter#cost");
	assert.equal(opened.hash, "#fake");
	assert.equal(previewLink(opened.href, "/"), base);
});
it("only accepts application paths from the active preview frame", () => {
	const frame = {} as Window;
	const message = (path: string) =>
		({ origin, source: frame, data: { type: "cubicle.preview.path", path } }) as MessageEvent;
	const valid = message("/pricing/?plan=starter#cost");
	assert.equal(previewLocation(valid, frame, base), valid.data.path);
	assert.equal(previewLocation(valid, {} as Window, base), undefined);
	assert.equal(previewLocation(valid, frame, "https://other.example"), undefined);
	for (const path of [
		"https://other.example",
		"//other.example",
		"/\\other.example",
		"/_cubicle/auth#secret",
		"/a/../_cubicle/session",
		"/.//example.com",
	])
		assert.equal(previewLocation(message(path), frame, base), undefined);
});

it("replays direct preview paths only on the same origin", () => {
	const url = `${origin}/pricing/`;
	assert.equal(previewLink(url, "/"), `${origin}/`);
	assert.equal(previewLink(url, "/docs?q=box#start"), `${origin}/docs?q=box#start`);
	assert.equal(previewLink(url, "//other.example"), url);
	assert.equal(previewLink(url, "/\\other.example"), url);
});

import type { MirrorEntry } from "../types/mirror";

import { describe, expect, it } from "vitest";

import { makeMirrorOptions } from "../../test/fixtures/mirrorOptions";
import { buildFirstManifest, buildManifest, MAX_SKIPPED, parseManifest } from "./mirrorManifest";

const HASH = "a".repeat(64);
const START = {
	startUrls: ["https://site.test/"],
	startedAt: new Date("2026-01-02T03:04:05.000Z"),
	options: makeMirrorOptions("https://me:secret@site.test/", "/home/someone/copy", {
		headers: { "X-Key": "secret" },
		cookies: [{ name: "id", value: "secret" }],
		userAgent: "secret",
		profileDir: "/home/someone/profile",
	}),
};
const RESULT = {
	state: "finished",
	stopReason: null,
	stopError: null,
	entries: [],
	errors: [],
	skipped: [],
	hasMoreSkipped: false,
	oldFiles: [],
	rewrittenFiles: 1,
	rewrittenLinks: 2,
	truncated: false,
} as const;

/** Make an entry. */
function makeEntry(url: string, kind: MirrorEntry["kind"], hash: string | null = HASH): MirrorEntry {
	const relPath = url.slice("https://".length);
	return { url, redirectedFrom: [], relPath, kind, contentType: "", status: 200, size: 10, hash, depth: 0, title: "" };
}

describe("buildManifest", () => {
	it("sorts and counts what was saved", () => {
		const entries = [
			makeEntry("https://site.test/b", "page"),
			makeEntry("https://site.test/a.png", "asset"),
			makeEntry("https://site.test/a", "page"),
		];
		const errors = [
			{ url: "https://site.test/z", result: "blocked", status: 403, error: "HTTP 403" } as const,
			{ url: "https://site.test/y", result: "failed", status: 404, error: "HTTP 404" } as const,
		];
		const manifest = buildManifest(START, { ...RESULT, entries, errors: [...errors], skipped: [], oldFiles: [] }, 1500);

		expect(manifest.entries.map(({ url }) => url.slice("https://site.test".length))).toEqual(["/a", "/b", "/a.png"]);
		expect(manifest.errors.map(({ status }) => status)).toEqual([404, 403]);
		expect(manifest.summary).toEqual({
			pages: 2,
			assets: 1,
			bytes: 30,
			errors: 1,
			blocked: 1,
			skipped: 0,
			rewrittenFiles: 1,
			rewrittenLinks: 2,
			truncated: false,
		});
		expect(manifest).toMatchObject({ startedAt: "2026-01-02T03:04:05.000Z", finishedAt: "2026-01-02T03:04:06.500Z" });
	});

	it("lists only so many skipped addresses, whoever skipped them, and says that there are more", () => {
		const skipped = Array.from({ length: MAX_SKIPPED + 1 }, (_, i) => ({ url: `${i}`, reason: "stopped" }) as const);
		const build = (count: number): ReturnType<typeof buildManifest> =>
			buildManifest(START, { ...RESULT, entries: [], errors: [], oldFiles: [], skipped: skipped.slice(0, count) }, 0);
		expect(build(MAX_SKIPPED)).toMatchObject({ hasMoreSkipped: false, summary: { skipped: MAX_SKIPPED } });
		expect(build(MAX_SKIPPED + 1)).toMatchObject({ hasMoreSkipped: true, summary: { skipped: MAX_SKIPPED } });
	});

	it("holds no secret and no path", () => {
		expect(JSON.stringify(buildFirstManifest(START))).not.toMatch(/secret|someone/);
	});
});

describe("parseManifest", () => {
	it("finds the files that are this tool's, in a finished mirror or not", () => {
		const entries = [makeEntry("https://a.test/1", "page"), makeEntry("https://a.test/kept", "page", null)];
		const oldFiles = [{ relPath: "a.test/2", hash: HASH }];
		const manifest = buildManifest(START, { ...RESULT, entries, errors: [], skipped: [], oldFiles }, 0);

		expect(parseManifest(JSON.stringify(manifest))).toEqual({
			isFinished: true,
			files: [{ relPath: "a.test/1", hash: HASH }, ...oldFiles],
		});
		expect(parseManifest(JSON.stringify(buildFirstManifest(START)))).toEqual({ isFinished: false, files: [] });
	});

	it("doesn't take somebody else's file for one", () => {
		for (const text of [
			"",
			"[]",
			"{}",
			'{"tool":"webspider","mode":"check"}',
			'{"tool":"webspider","mode":"mirror"}',
		]) {
			expect(parseManifest(text)).toBeNull();
		}
		const broken = { tool: "webspider", mode: "mirror", entries: [null, { relPath: 1, hash: HASH }], oldFiles: [{}] };
		expect(parseManifest(JSON.stringify(broken))?.files).toEqual([]);
	});
});

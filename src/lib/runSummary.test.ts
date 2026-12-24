import type { MirrorOutcome } from "../types/mirror";
import type { CheckFindings } from "../types/report";

import { describe, expect, it } from "vitest";

import { join } from "node:path";

import { makeFindings, makeUrl } from "../../test/fixtures/sampleFindings";
import { buildCheckReport } from "./checkReport";
import { getCheckSummary, getMirrorSummary, renderSummaryJson } from "./runSummary";

const FOLDER = join("C:", "my  sites", "out");
const FILES = {
	html: join(FOLDER, "report.html"),
	json: join(FOLDER, "report.json"),
	csv: join(FOLDER, "urls.csv"),
	broken: join(FOLDER, "broken.txt"),
	sitemap: join(FOLDER, "sitemap.xml"),
	moreSitemaps: [],
};

/** Get the summary of a check that found this. */
function summarizeCheck(findings: Partial<CheckFindings>, failOnBroken = true): ReturnType<typeof getCheckSummary> {
	return getCheckSummary({ report: buildCheckReport(makeFindings(findings)), files: FILES }, failOnBroken);
}

/** Get the summary of a mirror with one page, but for these changes. */
function summarizeMirror(
	manifest: Partial<MirrorOutcome["manifest"]>,
	changes: Partial<MirrorOutcome> = {},
): ReturnType<typeof getMirrorSummary> {
	const outcome = {
		manifest: {
			mode: "mirror",
			startUrls: ["https://example.com/"],
			stopReason: null,
			stopError: null,
			durationMs: 2000,
			entries: [{}],
			errors: [],
			summary: { pages: 1, assets: 2, bytes: 1024, errors: 0, blocked: 0, skipped: 0, truncated: false },
			...manifest,
		},
		manifestPath: join(FOLDER, "mirror.json"),
		homePath: join(FOLDER, "index.html"),
		isOldCopyKept: false,
		...changes,
	};
	return getMirrorSummary(outcome as MirrorOutcome);
}

describe("getCheckSummary", () => {
	it("says what was found and where the report is", () => {
		const { lines, json } = summarizeCheck({ urls: [makeUrl("/a", { status: "broken", error: "HTTP 404" })] });

		expect(lines).toContain("  Addresses:  1: 1 broken");
		expect(lines).toContain(`  Report:     ${FILES.html}`);
		expect(json).toMatchObject({ mode: "check", output: FOLDER, files: FILES, summary: { broken: 1 } });
	});

	it("says one and several properly", () => {
		const anchor = { from: "https://example.com/", text: "", to: "https://example.com/a", fragment: "x" };
		const invalid = { from: "https://example.com/", text: "", raw: "http://[" };
		const urls = [makeUrl("/a", { status: "redirect" })];
		const one = summarizeCheck({ urls, brokenAnchors: [anchor], invalidLinks: [invalid], invalidLinkCount: 1 });
		const two = summarizeCheck({
			urls: [...urls, makeUrl("/b", { status: "redirect" })],
			brokenAnchors: [anchor, { ...anchor, fragment: "y" }],
			invalidLinks: [invalid],
			invalidLinkCount: 2,
		});

		expect(one.lines).toContain("  Addresses:  1: 1 redirect");
		expect(one.lines).toContain("  Also:       1 broken anchor, 1 invalid address");
		expect(two.lines).toContain("  Addresses:  2: 2 redirects");
		expect(two.lines).toContain("  Also:       2 broken anchors, 2 invalid addresses");
	});

	it("counts everything there is to repair as broken, and pages that couldn't be read", () => {
		const link = { from: "https://example.com/", text: "" };
		const broken: Partial<CheckFindings>[] = [
			{ urls: [makeUrl("/a", { status: "broken" })] },
			{ brokenAnchors: [{ ...link, to: "https://example.com/a", fragment: "x" }] },
			{ invalidLinks: [{ ...link, raw: "http://[" }], invalidLinkCount: 1 },
			{ urls: [makeUrl("/a", { crawl: "failed", crawlError: "It crashed" })] },
		];
		for (const findings of broken) {
			expect(summarizeCheck(findings).exitCode, JSON.stringify(findings)).toBe(1);
			expect(summarizeCheck(findings, false).exitCode).toBe(0);
		}
	});

	it("doesn't count blocked, skipped or unchecked addresses", () => {
		for (const status of ["blocked", "skipped", "unchecked", "redirect", "ok"] as const) {
			expect(summarizeCheck({ urls: [makeUrl("/a", { status })] }).exitCode, status).toBe(0);
		}
	});

	it("tells an early end from broken links, and says why", () => {
		const urls = [makeUrl("/a", { status: "broken" })];
		const cancelled = summarizeCheck({ urls, stopReason: "cancelled" });
		const failed = summarizeCheck({ urls, stopReason: "failed", stopError: "The browser stopped unexpectedly" });

		expect(cancelled.exitCode).toBe(130);
		expect(cancelled.lines).toContain("  Partial:    The check was cancelled before it was done.");
		expect(failed.exitCode).toBe(3);
		expect(failed.lines.join("\n")).toContain("The browser stopped unexpectedly");
	});

	it("hides secrets in the start address", () => {
		const { lines } = summarizeCheck({ startUrls: ["https://example.com/?token=s3cret", "https://example.org/"] });

		expect(lines).toContain("  Start:      https://example.com/?token=<SECRET> (and 1 more)");
	});
});

describe("getMirrorSummary", () => {
	it("says what was saved and what to open", () => {
		const { lines, exitCode } = summarizeMirror({});

		expect(exitCode).toBe(0);
		expect(lines).toEqual([
			"Mirror done after 2.00s",
			"  Start:      https://example.com/",
			"  Saved:      1 page, 2 files, 1.00 KB",
			`  Folder:     ${FOLDER}`,
			`  Open:       ${join(FOLDER, "index.html")}`,
			`  List:       ${join(FOLDER, "mirror.json")}`,
		]);
	});

	it("says that the finished copy is still there", () => {
		const { lines, json, exitCode } = summarizeMirror(
			{ stopReason: "cancelled", entries: [] },
			{ isOldCopyKept: true, homePath: null },
		);

		expect(exitCode).toBe(130);
		expect(lines).toContain("  Note:       The finished copy that was in the folder is still there, unchanged.");
		expect(lines.join("\n")).not.toMatch(/Saved:|wasn't saved/);
		expect(json).toMatchObject({ isOldCopyKept: true, stopReason: "cancelled" });
	});

	it("fails when nothing was saved, with the reason", () => {
		const url = "https://example.com/";
		const errors = [{ url, result: "failed" as const, status: null, error: "There is no such host" }];
		const { lines, exitCode } = summarizeMirror({ entries: [], errors }, { homePath: null });

		expect(exitCode).toBe(3);
		expect(lines).toContain("  Note:       The start address wasn't saved: There is no such host");
	});

	it("fails when the mirror stopped by itself", () => {
		const { lines, exitCode } = summarizeMirror({ stopReason: "failed", stopError: "The disk is full.\x1b[2J" });

		expect(exitCode).toBe(3);
		expect(lines).toContain("  Note:       Something went wrong: The disk is full.");
	});
});

describe("renderSummaryJson", () => {
	it("escapes what could control a terminal, and stays the same JSON", () => {
		const value = { text: "\x1b[2J\x9b\u202eé\x7f\u2028\u2029\u200e\u200f\u061c" };
		const json = renderSummaryJson(value);

		expect(json).toContain("\\u001b[2J\\u009b\\u202eé\\u007f\\u2028\\u2029\\u200e\\u200f\\u061c");
		expect(JSON.parse(json)).toEqual(value);
	});
});

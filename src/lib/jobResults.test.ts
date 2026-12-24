import type { MirrorManifest } from "../types/mirror";

import { describe, expect, it } from "vitest";

import { makeFindings, makeReferrers, makeUrl, SITE } from "../../test/fixtures/sampleFindings";
import { buildCheckReport } from "./checkReport";
import { getCheckResult, getMirrorResult } from "./jobResults";

const hide = (text: string): string => text.replaceAll("hidden", "<SECRET>");

describe("getCheckResult", () => {
	it("gives the counts, the start of each list, and why something is missing", () => {
		const broken = Array.from({ length: 150 }, (_item, i) =>
			makeUrl(`${SITE}/broken-${i}`, { status: "broken", httpStatus: 404, crawl: null, referrers: makeReferrers(5) }),
		);
		const report = buildCheckReport(
			makeFindings({
				urls: [
					...broken,
					makeUrl(`${SITE}/unread`, { crawl: "failed", crawlError: "Too busy: hidden" }),
					makeUrl(`${SITE}/partly`, { crawl: "partial", crawlError: "A frame" }),
					makeUrl(`${SITE}/wall`, { status: "blocked", httpStatus: 403, error: "HTTP 403 hidden" }),
				],
				stopReason: "failed",
				stopError: "hidden went wrong",
			}),
		);

		const result = getCheckResult(report, hide);

		expect(result.summary).toEqual(report.summary);
		expect(result.broken.total).toBe(150);
		expect(result.broken.items).toHaveLength(100);
		expect(result.broken.items[0]).toMatchObject({ httpStatus: 404, problem: "HTTP 404" });
		expect(result.broken.items[0].referrers).toHaveLength(3);
		expect(result.unread.items.map(({ url, problem }) => [url, problem])).toEqual([
			[`${SITE}/partly`, "A frame"],
			[`${SITE}/unread`, "Too busy: <SECRET>"],
		]);
		expect(result.blocked.items[0].problem).toBe("HTTP 403 <SECRET>");
		expect(result.partialReasons[0]).toContain("<SECRET> went wrong");
		expect(result.partialReasons.length).toBeGreaterThan(1);
	});

	it("counts all invalid links, also those that the report leaves out", () => {
		const link = { raw: "http://[", from: `${SITE}/`, text: "" };
		const findings = makeFindings({ invalidLinks: Array(100).fill(link), invalidLinkCount: 150 });
		const { invalidLinks, summary } = getCheckResult(buildCheckReport(findings), hide);
		expect(invalidLinks.items).toHaveLength(100);
		expect(invalidLinks.total).toBe(150);
		expect(summary.invalidLinks).toBe(150);
	});
});

describe("getMirrorResult", () => {
	it("gives the pages and what is missing, and says when the earlier copy stays", () => {
		const page = { kind: "page", url: `${SITE}/`, title: "Home", relPath: "site.test/index.html", size: 9, hash: "0" };
		const manifest = {
			summary: { pages: 1 },
			stopReason: "failed",
			stopError: "hidden",
			durationMs: 5,
			entries: [page, { ...page, kind: "asset", url: `${SITE}/a.png` }],
			errors: [{ url: `${SITE}/b`, result: "failed", status: null, error: "hidden" }],
			skipped: [{ url: `${SITE}/c`, reason: "depth" }],
			hasMoreSkipped: true,
		} as unknown as MirrorManifest;

		const result = getMirrorResult({ manifest, manifestPath: "", homePath: null, isOldCopyKept: true }, hide);

		expect(result).toMatchObject({ mode: "mirror", isOldCopyKept: true, stopReason: "failed", stopError: "<SECRET>" });
		expect(result.pages).toEqual({
			total: 1,
			items: [{ url: `${SITE}/`, title: "Home", relPath: "site.test/index.html", size: 9 }],
		});
		expect(result.errors.items[0].error).toBe("<SECRET>");
		expect(result.skipped.total).toBe(1);
		expect(result.hasMoreSkipped).toBe(true);
	});
});

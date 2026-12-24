import type { CheckedUrl, CheckFindings, Referrer } from "../../src/types/report";

/** The site of the sample report. The ".test" ending never leads to a real site. */
export const SITE = "https://site.test";

/** Texts that would do harm in a report that doesn't escape them. `pwned` is what they would set. */
export const HOSTILE_TEXTS = [
	`</script><script>window.pwned=1</script>`,
	`"><img src="https://evil.test/x.png" onerror="window.pwned=1">`,
	`<!--<script>`,
	`]]></loc><evil/>`,
	`=HYPERLINK("https://evil.test/","x")`,
	`' onmouseover='window.pwned=1`,
];

/**
 * Make one address's record: a page that works, was read, and isn't linked from anywhere.
 * @param url Its address
 * @param changes What is different
 * @return The record
 */
export function makeUrl(url: string, changes: Partial<CheckedUrl> = {}): CheckedUrl {
	return {
		url,
		status: "ok",
		kind: "page",
		httpStatus: 200,
		contentType: "text/html",
		title: "",
		depth: 1,
		finalUrl: null,
		redirects: [],
		error: null,
		reason: null,
		method: "browser",
		durationMs: 12,
		size: null,
		crawl: "done",
		crawlError: null,
		noindex: false,
		canonicalUrl: null,
		referrers: [],
		referrerCount: 0,
		...changes,
	};
}

/**
 * Make places where an address was found.
 * @param count How many
 * @return One link on each of that many pages
 */
export function makeReferrers(count: number): Referrer[] {
	return Array.from({ length: count }, (_item, i) => ({
		from: `${SITE}/from-${i + 1}`,
		text: `Link ${i + 1}`,
		tag: "a",
	}));
}

/**
 * Make what a check found. Without changes: one page, and a check that ran to its end.
 * @param changes What is different
 * @return The findings
 */
export function makeFindings(changes: Partial<CheckFindings> = {}): CheckFindings {
	return {
		startUrls: [`${SITE}/`],
		startedAt: "2026-01-02T03:04:05.678Z",
		finishedAt: "2026-01-02T03:06:05.678Z",
		durationMs: 120_000,
		options: {
			depth: null,
			concurrency: 4,
			delayMs: 100,
			timeoutMs: 30_000,
			waitMs: 0,
			maxUrls: 5000,
			include: [],
			exclude: [],
			sameDomain: false,
			ignoreRobots: false,
			ignoreHttpsErrors: false,
			noExternal: false,
			checkAnchors: true,
			checkMailto: false,
			blockMedia: false,
			headed: false,
			browser: "Google Chrome",
			lang: "en-US",
		},
		urls: [makeUrl(`${SITE}/`, { title: "Home", depth: 0 })],
		brokenAnchors: [],
		invalidLinks: [],
		invalidLinkCount: 0,
		ignoredSchemes: {},
		truncated: false,
		stopReason: null,
		stopError: null,
		...changes,
	};
}

/**
 * Make findings with one address for everything a report can show.
 * @return The findings, of a check that was cancelled
 */
export function makeFullFindings(): CheckFindings {
	const place = makeReferrers(1);
	return makeFindings({
		urls: [
			makeUrl(`${SITE}/`, { title: "Home", depth: 0 }),
			makeUrl(`${SITE}/list?p=1`, { title: "List, page 1" }),
			makeUrl(`${SITE}/list?p=2`, { title: "List, page 2" }),
			makeUrl(`${SITE}/docs/guide/start.html`, { title: "Start", depth: 2 }),
			makeUrl(`${SITE}/frames`, { crawl: "partial", crawlError: "Frame https://other.test/: timeout" }),
			makeUrl(`${SITE}/unread`, { crawl: "failed", crawlError: "The page stopped answering" }),
			makeUrl(`${SITE}/deep`, { crawl: "past-depth", method: "request" }),
			makeUrl(`${SITE}/gone`, {
				status: "broken",
				httpStatus: 404,
				error: "HTTP 404",
				crawl: null,
				referrers: makeReferrers(25),
				referrerCount: 1300,
			}),
			makeUrl("https://down.test/", {
				status: "broken",
				kind: "external",
				httpStatus: null,
				contentType: "",
				error: "net::ERR_CONNECTION_REFUSED",
				crawl: null,
				referrers: place,
				referrerCount: 1,
			}),
			makeUrl("https://guarded.test/", {
				status: "blocked",
				kind: "external",
				httpStatus: 403,
				crawl: null,
				error: "HTTP 403",
			}),
			makeUrl(`${SITE}/old`, {
				status: "redirect",
				finalUrl: `${SITE}/list?p=1`,
				redirects: [
					{ url: `${SITE}/old`, status: 301 },
					{ url: `${SITE}/older`, status: 302 },
				],
				crawl: null,
			}),
			makeUrl(`${SITE}/private`, {
				status: "skipped",
				reason: "robots.txt",
				httpStatus: null,
				contentType: "",
				crawl: null,
				method: null,
			}),
			makeUrl("https://busy.test/", {
				status: "skipped",
				reason: "robots-unreachable",
				error: "HTTP 503",
				httpStatus: null,
				contentType: "",
				crawl: null,
				method: null,
			}),
			makeUrl(`${SITE}/later`, {
				status: "unchecked",
				httpStatus: null,
				contentType: "",
				crawl: null,
				method: null,
			}),
			makeUrl(`${SITE}/logo.png`, { kind: "asset", contentType: "image/png", crawl: null, method: "request" }),
			makeUrl("mailto:info@site.test", {
				kind: "mailto",
				httpStatus: null,
				contentType: "",
				crawl: null,
				method: "mailto",
				mx: ["10 mail.site.test"],
			}),
			makeUrl("mailto:nobody", {
				status: "broken",
				kind: "mailto",
				httpStatus: null,
				contentType: "",
				crawl: null,
				method: "mailto",
				error: "Invalid mail address",
			}),
		],
		brokenAnchors: [{ from: `${SITE}/`, to: `${SITE}/list?p=1`, fragment: "100% sure", text: "Sure" }],
		invalidLinks: [{ raw: "http://bad host/", from: `${SITE}/`, text: "Bad" }],
		invalidLinkCount: 1,
		ignoredSchemes: { "tel:": 3 },
		stopReason: "cancelled",
	});
}

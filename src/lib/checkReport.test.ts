import { describe, expect, it } from "vitest";

import { makeFindings, makeFullFindings, makeReferrers, makeUrl, SITE } from "../../test/fixtures/sampleFindings";
import { VERSION } from "./appInfo";
import { buildCheckReport, describeUrl, getAnchorAddress, getPartialReasons, isCheckReport } from "./checkReport";

describe("buildCheckReport", () => {
	it("counts every kind of result", () => {
		expect(buildCheckReport(makeFullFindings()).summary).toEqual({
			total: 17,
			ok: 9,
			broken: 3,
			blocked: 1,
			redirect: 1,
			skipped: 2,
			unchecked: 1,
			mailto: 2,
			pagesCrawled: 5,
			pagesUnread: 2,
			pagesPastDepth: 1,
			assetsChecked: 1,
			externalChecked: 2,
			brokenAnchors: 1,
			invalidLinks: 1,
			ignoredSchemes: { "tel:": 3 },
			truncated: false,
			stopReason: "cancelled",
			isPartial: true,
		});
	});

	it("doesn't count a skipped file or other site as checked", () => {
		const skipped = { status: "skipped", reason: "excluded", method: null, crawl: null } as const;
		const { summary } = buildCheckReport(
			makeFindings({
				urls: [
					makeUrl(`${SITE}/a.png`, { ...skipped, kind: "asset" }),
					makeUrl("https://other.test/", { ...skipped, kind: "external" }),
				],
			}),
		);
		expect(summary).toMatchObject({ skipped: 2, assetsChecked: 0, externalChecked: 0 });
	});

	it("keeps blocked, unread and unreached addresses out of the broken ones", () => {
		const report = buildCheckReport(makeFullFindings());
		expect(report.broken.map(({ url }) => url)).toEqual(["https://down.test/", `${SITE}/gone`, "mailto:nobody"]);
		expect(report.blocked.map(({ url }) => url)).toEqual(["https://guarded.test/"]);
		expect(report.redirects.map(({ url }) => url)).toEqual([`${SITE}/old`]);
		expect(report.mailto.map(({ url }) => url)).toEqual(["mailto:nobody", "mailto:info@site.test"]);
	});

	it("gives the same report whatever order the addresses were found in", () => {
		const findings = makeFullFindings();
		const reversed = { ...findings, urls: [...findings.urls].reverse() };
		expect(buildCheckReport(reversed)).toEqual(buildCheckReport(findings));
	});

	it("sorts by status, then by the address's characters rather than a language's alphabet", () => {
		const urls = ["b", "a", "B", "%C3%A9"].map((name) => makeUrl(`${SITE}/${name}`));
		urls.push(makeUrl(`${SITE}/z`, { status: "broken" }));
		const sorted = buildCheckReport(makeFindings({ urls })).urls.map(({ url }) => url.slice(SITE.length + 1));
		expect(sorted).toEqual(["z", "%C3%A9", "B", "a", "b"]);
	});

	it("removes user names and passwords from every address", () => {
		const secret = "https://user:hunter2@site.test/";
		const report = buildCheckReport(
			makeFindings({
				startUrls: [secret],
				urls: [
					makeUrl(secret, {
						finalUrl: `${secret}b`,
						redirects: [{ url: `${secret}c`, status: 301 }],
						canonicalUrl: `${secret}d`,
						referrers: [{ from: `${secret}e`, text: "", tag: "a" }],
						error: `Failed at ${secret}`,
						crawlError: `Failed at ${secret}`,
					}),
				],
				brokenAnchors: [{ from: secret, to: secret, fragment: "x", text: "" }],
				invalidLinks: [
					{ raw: "http://user:hunter2@bad host/", from: secret, text: "" },
					{ raw: `http://user:${"x".repeat(300)}hunter2@bad host/`, from: secret, text: "" },
				],
				stopReason: "failed",
				stopError: `Failed at ${secret}`,
			}),
		);
		expect(JSON.stringify(report)).not.toMatch(/user|hunter2|xxx/);
		expect(report.startUrls).toEqual([`${SITE}/`]);
		expect(report.urls[0]).toMatchObject({ url: `${SITE}/`, finalUrl: `${SITE}/b`, brokenAnchors: 1 });
	});

	it("keeps query strings and an @ in a path", () => {
		const url = `${SITE}/@someone?token=abc&x=%20`;
		expect(buildCheckReport(makeFindings({ urls: [makeUrl(url)] })).urls[0].url).toBe(url);
	});

	it("hides secrets in the settings", () => {
		const findings = makeFindings();
		const options = { ...findings.options, include: ["https://a:pw@site.test/*"], headers: { "X-Key": "abc123" } };
		const report = buildCheckReport({ ...findings, options });
		expect(report.options).toMatchObject({ include: ["https://<SECRET>@site.test/*"], depth: null, headed: false });
		expect(JSON.stringify(report)).not.toContain("abc123");
	});

	it("puts texts from pages on one line and cuts long ones", () => {
		const urls = [makeUrl(`${SITE}/`, { title: `A\n\tB\u202e${"c".repeat(5000)}`, contentType: "x".repeat(5000) })];
		const [record] = buildCheckReport(makeFindings({ urls })).urls;
		expect(record.title).toMatch(/^A B c+…$/);
		expect(record.title.length).toBe(300);
		expect(record.contentType.length).toBe(100);
	});

	it("counts broken anchors on the page they lead to", () => {
		const anchor = { from: `${SITE}/a`, to: `${SITE}/`, fragment: "x", text: "" };
		const report = buildCheckReport(makeFindings({ brokenAnchors: [anchor, { ...anchor, fragment: "y" }] }));
		expect(report.urls[0].brokenAnchors).toBe(2);
		expect(report.summary.brokenAnchors).toBe(2);
	});

	it("lists anchors, invalid addresses and schemes in one order, whatever order they were found in", () => {
		const anchors = ["b", "a"].flatMap((from) =>
			["y", "x"].map((fragment) => ({ from: `${SITE}/${from}`, to: `${SITE}/`, fragment, text: "" })),
		);
		const links = ["b", "a"].map((from) => ({ raw: "http://", from: `${SITE}/${from}`, text: "" }));
		const findings = makeFindings({
			brokenAnchors: anchors,
			invalidLinks: links,
			ignoredSchemes: { "tel:": 1, "data:": 2 },
		});
		const report = buildCheckReport(findings);

		expect(report.brokenAnchors).toEqual([...anchors].reverse());
		expect(report.invalidLinks).toEqual([...links].reverse());
		expect(Object.keys(report.ignoredSchemes)).toEqual(["data:", "tel:"]);
		expect(Object.keys(report.summary.ignoredSchemes)).toEqual(["data:", "tel:"]);
	});

	it("keeps the real number of places when only the first ones are listed", () => {
		const url = makeUrl(`${SITE}/`, { referrers: makeReferrers(3), referrerCount: 900 });
		expect(buildCheckReport(makeFindings({ urls: [url] })).urls[0].referrerCount).toBe(900);
		const wrongCount = { ...url, referrerCount: 0 };
		expect(buildCheckReport(makeFindings({ urls: [wrongCount] })).urls[0].referrerCount).toBe(3);
	});

	it("says which version made it, and leaves the findings as they were", () => {
		const findings = makeFullFindings();
		expect(buildCheckReport(findings)).toMatchObject({ tool: "webspider", version: VERSION, mode: "check" });
		expect(findings).toEqual(makeFullFindings());
	});
});

describe("getPartialReasons", () => {
	it("says nothing about a complete check", () => {
		const report = buildCheckReport(makeFindings());
		expect(report.summary.isPartial).toBe(false);
		expect(getPartialReasons(report)).toEqual([]);
	});

	it("names each reason", () => {
		const urls = [makeUrl(`${SITE}/`, { status: "unchecked" })];
		const failed = { urls, truncated: true, stopReason: "failed", stopError: "The browser stopped" } as const;
		const report = buildCheckReport(makeFindings(failed));
		expect(report.summary.isPartial).toBe(true);
		expect(getPartialReasons(report)).toEqual([
			"The check stopped early because something went wrong: The browser stopped",
			"Addresses found but not checked: 1.",
			"The check reached its limit of 5000 addresses (--max-urls), so others were left out.",
		]);
	});

	it.each([
		["a page whose links couldn't be read", { crawl: "failed" }, "Pages whose links couldn't all be read: 1."],
		["a page with an unread frame", { crawl: "partial" }, "Pages whose links couldn't all be read: 1."],
		["a blocked page", { status: "blocked", crawl: null }, "Pages not opened"],
		["an unreachable robots.txt", { status: "skipped", reason: "robots-unreachable", crawl: null }, "Pages not opened"],
	] as const)("calls a check with %s partial", (_name, change, reason) => {
		const report = buildCheckReport(makeFindings({ urls: [makeUrl(`${SITE}/`, change)] }));
		expect(report.summary.isPartial).toBe(true);
		expect(getPartialReasons(report)).toEqual([expect.stringContaining(reason)]);
	});

	it.each([
		["a page past --depth", { crawl: "past-depth" }],
		["a broken page", { status: "broken", crawl: null }],
		["a page that robots.txt doesn't allow", { status: "skipped", reason: "robots.txt", crawl: null }],
		["a blocked link to another site", { kind: "external", status: "blocked", crawl: null }],
	] as const)("doesn't call a check with %s partial", (_name, change) => {
		const report = buildCheckReport(makeFindings({ urls: [makeUrl(`${SITE}/`, change)] }));
		expect(report.summary.isPartial).toBe(false);
		expect(getPartialReasons(report)).toEqual([]);
	});

	it.each([{ truncated: true }, { stopReason: "cancelled" as const }, { stopReason: "failed" as const }])(
		"calls a check partial with %o",
		(change) => {
			const report = buildCheckReport(makeFindings(change));
			expect(report.summary.isPartial).toBe(true);
			expect(getPartialReasons(report)).toHaveLength(1);
		},
	);
});

describe("describeUrl", () => {
	it("explains each address that isn't fine", () => {
		const texts = buildCheckReport(makeFullFindings()).urls.map((record) => [record.url, describeUrl(record)]);
		expect(Object.fromEntries(texts)).toMatchObject({
			[`${SITE}/`]: "",
			[`${SITE}/old`]: "",
			[`${SITE}/gone`]: "HTTP 404",
			[`${SITE}/private`]: "robots.txt doesn't allow it",
			"https://busy.test/": "robots.txt couldn't be read: HTTP 503",
			[`${SITE}/later`]: "The check stopped before its turn",
		});
	});

	it("never leaves a broken address without a reason", () => {
		const urls = [
			makeUrl(`${SITE}/a`, { status: "broken", httpStatus: null }),
			makeUrl(`${SITE}/b`, { status: "blocked", httpStatus: 429 }),
		];
		expect(buildCheckReport(makeFindings({ urls })).urls.map(describeUrl)).toEqual(["No answer", "HTTP 429"]);
	});

	it("says why an address couldn't be checked", () => {
		const urls = [makeUrl("mailto:a@site.test", { status: "unchecked", error: "The lookup failed: ETIMEOUT" })];

		expect(buildCheckReport(makeFindings({ urls })).urls.map(describeUrl)).toEqual(["The lookup failed: ETIMEOUT"]);
	});
});

describe("getAnchorAddress", () => {
	it.each(["part", "100% sure", "a%20b", "é", 'x"><b>'])("gives an address that decodes to '%s'", (fragment) => {
		const address = getAnchorAddress({ from: "", to: `${SITE}/a?b=1`, fragment, text: "" });
		expect(address.startsWith(`${SITE}/a?b=1#`)).toBe(true);
		expect(decodeURIComponent(new URL(address).hash.slice(1))).toBe(fragment);
	});
});

describe("isCheckReport", () => {
	it("accepts a report that was saved as JSON", () => {
		expect(isCheckReport(JSON.parse(JSON.stringify(buildCheckReport(makeFullFindings()))))).toBe(true);
	});

	it("refuses anything else", () => {
		const report = buildCheckReport(makeFindings());
		const others = [
			null,
			[],
			{},
			"x",
			{ ...report, mode: "mirror" },
			{ ...report, summary: {} },
			{ ...report, blocked: undefined },
		];
		for (const other of others) expect(isCheckReport(other)).toBe(false);
	});
});

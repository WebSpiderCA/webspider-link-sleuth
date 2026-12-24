import { describe, expect, it } from "vitest";

import { isPathAllowed, parseRobots } from "./robotsParser";

/**
 * Check a path on a test site against a robots.txt.
 * @param robotsTxt The file's lines
 * @param path Path and query, escaped or not
 * @return True when it may be requested
 */
function isAllowed(robotsTxt: string[], path: string): boolean {
	return isPathAllowed(parseRobots(robotsTxt.join("\n")).rules, new URL(path, "https://site.test"));
}

/**
 * Check a path against rules for every crawler.
 * @param rules `Allow` and `Disallow` lines
 * @param path Path and query, escaped or not
 * @return True when it may be requested
 */
function isAllowedBy(rules: string[], path: string): boolean {
	return isAllowed(["User-agent: *", ...rules], path);
}

describe("which group applies", () => {
	it.each(["webspider", "WebSpider", "webspider/1.0", "WebSpider Link Sleuth", "webspider # us"])(
		"takes the group for %s as ours",
		(agent) => {
			expect(isAllowed([`User-agent: ${agent}`, "Disallow: /"], "/a")).toBe(false);
		},
	);

	it.each(["not-webspider", "webspider-pro", "webspider2", "webspider_x", "mywebspider/1.0", "web", ""])(
		"leaves the group for %j to another crawler",
		(agent) => {
			expect(isAllowed([`User-agent: ${agent}`, "Disallow: /"], "/a")).toBe(true);
		},
	);

	it("uses the group for every crawler only when none names us", () => {
		const robotsTxt = ["User-agent: *", "Disallow: /", "User-agent: webspider", "Disallow: /private"];

		expect(isAllowed(robotsTxt, "/a")).toBe(true);
		expect(isAllowed(robotsTxt, "/private")).toBe(false);
		expect(isAllowed(["User-agent: *", "Disallow: /", "", "User-agent: webspider"], "/a")).toBe(true);
	});

	it("merges every group that names us", () => {
		const robotsTxt = [
			"User-agent: webspider",
			"Disallow: /a",
			"User-agent: other",
			"Disallow: /b",
			"User-agent: WEBSPIDER",
			"Disallow: /c",
		];

		expect(["/a", "/b", "/c"].map((path) => isAllowed(robotsTxt, path))).toEqual([false, true, false]);
	});

	it("shares a group between User-agent lines in a row, whatever stands between them", () => {
		const between = ["Sitemap: https://site.test/sitemap.xml", "", "# comment", "not a line"];

		expect(isAllowed(["User-agent: webspider", ...between, "User-agent: other", "Disallow: /"], "/a")).toBe(false);
	});

	it("starts a new group after an empty rule or a crawl delay", () => {
		expect(isAllowed(["User-agent: webspider", "Disallow:", "User-agent: other", "Disallow: /"], "/a")).toBe(true);
		expect(isAllowed(["User-agent: webspider", "Crawl-delay: 1", "User-agent: b", "Disallow: /"], "/a")).toBe(true);
	});

	it("ignores rules before the first group", () => {
		expect(isAllowed(["Disallow: /", "Crawl-delay: 5", "User-agent: *", "Disallow: /b"], "/a")).toBe(true);
	});
});

describe("reading the file", () => {
	it.each([
		["LF", "\n"],
		["CRLF", "\r\n"],
		["CR", "\r"],
	])("reads lines that end in %s", (_name, lineEnd) => {
		const { rules, crawlDelayMs } = parseRobots(["User-agent: *", "Disallow: /a", "Crawl-delay: 2"].join(lineEnd));

		expect(rules).toHaveLength(1);
		expect(crawlDelayMs).toBe(2000);
	});

	it("ignores case in keys, spaces and comments", () => {
		const robotsTxt = ["\t USER-AGENT :\t* ", "  disALLOW:/a # not /b"];

		expect(isAllowed(robotsTxt, "/a")).toBe(false);
		expect(isAllowed(robotsTxt, "/b")).toBe(true);
	});

	it("finds no rules in an empty file or a web page", () => {
		const none = { rules: [], crawlDelayMs: 0 };

		expect(parseRobots("")).toEqual(none);
		expect(parseRobots("<!doctype html><style>a { color: red }</style><p>Not found: sorry</p>")).toEqual(none);
	});
});

describe("crawl delay", () => {
	it.each([
		["10", 10_000],
		["0.5", 500],
		["0", 0],
		["-1", 0],
		["soon", 0],
		["", 0],
		["Infinity", 0],
		["99999999", 99_999_999_000],
		// A number, but too large for one once it is in milliseconds.
		["1e308", 0],
	])("reads %j as %i ms", (value, expected) => {
		expect(parseRobots(`User-agent: *\nCrawl-delay: ${value}`).crawlDelayMs).toBe(expected);
	});

	it("takes the longest of our groups, and none of the others'", () => {
		const lines = ["User-agent: *", "Crawl-delay: 60"];
		for (const seconds of [1, 5, 2]) lines.push("User-agent: webspider", `Crawl-delay: ${seconds}`);

		expect(parseRobots(lines.join("\n")).crawlDelayMs).toBe(5000);
	});
});

describe("matching", () => {
	it("matches from the start of the path, in the right case", () => {
		expect(isAllowedBy(["Disallow: /fish"], "/fishing/rod?a=1")).toBe(false);
		expect(isAllowedBy(["Disallow: /fish"], "/Fish")).toBe(true);
		expect(isAllowedBy(["Disallow: /fish"], "/a/fish")).toBe(true);
		expect(isAllowedBy(["Disallow: /fish/"], "/fish")).toBe(true);
		expect(isAllowedBy(["Disallow: fish"], "/fish")).toBe(true);
	});

	it("matches the query too", () => {
		expect(isAllowedBy(["Disallow: /*?print="], "/page?print=1")).toBe(false);
		expect(isAllowedBy(["Disallow: /*?print="], "/page")).toBe(true);
	});

	it.each([
		["/*.php", "/a/b.php?x=1", true],
		["/*.php$", "/a/b.php?x=1", false],
		["/*.php$", "/a.php/b.php", true],
		["/a*b*c", "/a-b-b-c-d", true],
		["/a*b*c", "/a-c-b", false],
		["/a*", "/a", true],
		["/a*$", "/abc", true],
		["/a**c$", "/abc", true],
		["/a$", "/a", true],
		["/a$", "/ab", false],
		["/*ab$", "/aab", true],
		["*.pdf", "/files/a.pdf", true],
		["/$", "/", true],
		["/a$b", "/a$b", true],
		["/a$b", "/a", false],
	])("rule %s on %s: %s", (rule, path, isMatch) => {
		expect(isAllowedBy([`Disallow: ${rule}`], path)).toBe(!isMatch);
	});

	it("lets the longest rule win, wherever it stands", () => {
		const rules = ["Disallow: /a", "Allow: /a/b", "Disallow: /a/b/c"];

		for (const lines of [rules, [...rules].reverse()]) {
			expect(["/a", "/a/b", "/a/b/c"].map((path) => isAllowedBy(lines, path))).toEqual([false, true, false]);
		}
	});

	it("counts wildcards towards a rule's length", () => {
		expect(isAllowedBy(["Allow: /page", "Disallow: /*.htm"], "/page.htm")).toBe(false);
		expect(isAllowedBy(["Allow: /$", "Disallow: /"], "/")).toBe(true);
		expect(isAllowedBy(["Disallow: /a$", "Allow: /a"], "/a")).toBe(false);
	});

	it("lets Allow win a tie", () => {
		expect(isAllowedBy(["Disallow: /page", "Allow: /page"], "/page")).toBe(true);
		expect(isAllowedBy(["Allow: /page", "Disallow: /page"], "/page")).toBe(true);
		expect(isAllowedBy(["Disallow: /caf%C3%A9", "Allow: /café"], "/café")).toBe(true);
	});

	it("always allows robots.txt itself", () => {
		expect(isAllowedBy(["Disallow: /"], "/robots.txt")).toBe(true);
		expect(isAllowedBy(["Disallow: /"], "/a/robots.txt")).toBe(false);
	});

	it("always allows robots.txt itself, however it is escaped, but nothing like it", () => {
		for (const path of ["/%72obots.txt", "/robots%2Etxt", "/robots%2etxt?a=1"]) {
			expect(isAllowedBy(["Disallow: /"], path)).toBe(true);
		}
		for (const path of ["/robots.txt2", "/robots.txt/", "/%2Frobots.txt", "/ROBOTS.txt", "/robots.txt%3Fa"]) {
			expect(isAllowedBy(["Disallow: /"], path)).toBe(false);
		}
	});

	it("isn't stalled by a rule with many wildcards", () => {
		const rule = `Disallow: /${"*a".repeat(50)}b`;

		// Trying every way to place the wildcards would take longer than any test may run.
		expect(isAllowedBy([rule], `/${"a".repeat(2000)}`)).toBe(true);
		expect(isAllowedBy([rule], `/${"a".repeat(2000)}b`)).toBe(false);
	});
});

describe("escaped characters", () => {
	it.each([
		["/café", "/café"],
		["/caf%c3%a9", "/café"],
		["/CAF%C3%89", "/CAFÉ"],
		["/%62%61r", "/bar"],
		["/bar", "/%62%61r"],
		["/a b", "/a%20b"],
		["/a:b", "/a%3Ab"],
		["/a%3ab", "/a:b"],
		["/a-%2A$", "/a-*"],
		["/a-%24", "/a-$"],
		["/100%", "/100%"],
		["/a%2Fb", "/a%2fb"],
		["/go?to=https://x.test", "/go?to=https%3A%2F%2Fx.test"],
		["/go?to=https%3A%2F%2Fx.test", "/go?to=https://x.test"],
		["/*to=https%3A%2F%2F", "/go?to=https://x.test"],
	])("rule %s covers %s", (rule, path) => {
		expect(isAllowedBy([`Disallow: ${rule}`], path)).toBe(false);
	});

	it.each([
		["/a%2Fb", "/a/b"],
		["/a/b", "/a%2Fb"],
		["/a?b", "/a%3Fb"],
		["/a-%2A$", "/a-b"],
	])("rule %s doesn't cover %s", (rule, path) => {
		expect(isAllowedBy([`Disallow: ${rule}`], path)).toBe(true);
	});
});

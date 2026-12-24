import { describe, expect, it } from "vitest";

import { parseCrawlScope } from "./crawlScope";

const OPTIONS = { startUrls: ["https://site.test/a"], include: [], exclude: [], sameDomain: false };

/** Get the start addresses as texts. */
function getStarts(startUrls: string[]): string[] {
	return parseCrawlScope({ ...OPTIONS, startUrls })
		.getStartUrls()
		.map((url) => url.href);
}

describe("parseCrawlScope", () => {
	it("keeps each start address once, without its fragment and login", () => {
		expect(getStarts(["https://site.test", "HTTPS://me:pw@Site.test/#x", "https://site.test/b"])).toEqual([
			"https://site.test/",
			"https://site.test/b",
		]);
	});

	it("refuses an address that isn't one, without showing its password", () => {
		expect(() => getStarts(["site.test"])).toThrow('The start address "site.test" isn\'t a web address');
		expect(() => getStarts(["ftp://me:pass-word@site.test/"])).toThrow(/^(?!.*pass-word)/);
		expect(() => getStarts([])).toThrow("no start address");
	});

	it("refuses a filter that can't be read", () => {
		expect(() => parseCrawlScope({ ...OPTIONS, exclude: ["re:("] })).toThrow("re:(");
	});

	it("finds the login, decoded", () => {
		const startUrls = ["https://site.test/", "https://some%40one:p%C3%A4ss%20word@site.test:8443/"];

		expect(parseCrawlScope({ ...OPTIONS, startUrls }).getLogin()).toEqual({
			origin: "https://site.test:8443",
			username: "some@one",
			password: "päss word",
		});
		expect(parseCrawlScope(OPTIONS).getLogin()).toBeUndefined();
		expect(parseCrawlScope({ ...OPTIONS, startUrls: ["https://a%b:c@site.test/"] }).getLogin()?.username).toBe("a%b");
	});

	it("refuses two logins, which the browser can't use together", () => {
		const parse = (...startUrls: string[]): unknown => parseCrawlScope({ ...OPTIONS, startUrls });

		expect(() => parse("https://a:b@site.test/1", "https://a:b@site.test/2")).not.toThrow();
		expect(() => parse("https://a:b@site.test/1", "https://a:c@site.test/2")).toThrow("more than one login");
		expect(() => parse("https://a:b@site.test/", "http://a:b@site.test/")).toThrow("more than one login");
	});
});

describe("CrawlScope", () => {
	it("knows the site's own addresses, and with sameDomain those of hosts below it", () => {
		const isOwn = (address: string, sameDomain: boolean): boolean =>
			parseCrawlScope({ ...OPTIONS, sameDomain }).isOwnUrl(new URL(address));

		expect(isOwn("http://site.test:8080/b", false)).toBe(true);
		expect(isOwn("https://docs.site.test/", false)).toBe(false);
		expect(isOwn("https://docs.site.test/", true)).toBe(true);
	});

	it("applies the filters to all but the start addresses", () => {
		const scope = parseCrawlScope({ ...OPTIONS, exclude: ["*/a", "*/b"] });

		expect(["a#x", "b", "c"].map((path) => scope.isExcluded(new URL(`https://site.test/${path}`)))).toEqual([
			false,
			true,
			false,
		]);
	});

	it.each([
		["https://site.test/", "https://www.site.test/", true],
		["https://www.site.test/", "https://site.test/home", true],
		["https://site.test/", "https://login.site.test/", false],
		["https://site.test/", "https://other.test/", false],
		["https://site.test/", "http://site.test:81/", true],
	])("takes where a start address leads for the site: %s to %s is %s", (from, to, expected) => {
		const scope = parseCrawlScope({ ...OPTIONS, startUrls: [from] });

		expect(scope.followStart(new URL(from), new URL(to))).toBe(expected);
		expect(scope.isOwnUrl(new URL("/page", to))).toBe(expected);
		expect(scope.isOwnUrl(new URL("/page", from))).toBe(true);
	});
});

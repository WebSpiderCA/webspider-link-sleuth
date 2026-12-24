import { parseFragment } from "parse5";
import { describe, expect, it } from "vitest";

import type { SitemapFile } from "./sitemap";

import { makeFindings, makeFullFindings, makeUrl, SITE } from "../../test/fixtures/sampleFindings";
import { buildCheckReport } from "./checkReport";
import { renderSitemaps } from "./sitemap";

/**
 * Make the pages of a sitemap.
 * @param urls Their addresses
 * @return The entries
 */
function makePages(...urls: string[]): { url: string; title: string; depth: number }[] {
	return urls.map((url) => ({ url, title: "", depth: 0 }));
}

/**
 * Read files into texts.
 * @param files The files
 * @return Each file's text by its name
 */
function readFiles(files: SitemapFile[]): Record<string, string> {
	return Object.fromEntries(files.map(({ name, content }) => [name, [...content].join("")]));
}

/**
 * Find the addresses in a sitemap or an index.
 * @param xml The file
 * @return The addresses
 */
function findAddresses(xml: string): string[] {
	return [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map(([, address]) => {
		const [node] = parseFragment(address).childNodes;
		return "value" in node ? node.value : "";
	});
}

describe("isSitemapUrl, through the report's sitemap", () => {
	it("lists only working pages of the site", () => {
		expect(buildCheckReport(makeFullFindings()).sitemap.map(({ url }) => url.slice(SITE.length))).toEqual([
			"/",
			"/deep",
			"/docs/guide/start.html",
			"/frames",
			"/list?p=1",
			"/list?p=2",
			"/unread",
		]);
	});

	it.each([
		{ kind: "asset" as const },
		{ kind: "external" as const },
		{ status: "redirect" as const },
		{ status: "broken" as const },
		{ httpStatus: 203 },
		{ httpStatus: null },
		{ contentType: "application/pdf" },
		{ contentType: "" },
		{ noindex: true },
		{ canonicalUrl: `${SITE}/main` },
	])("leaves out a page with %o", (change) => {
		expect(buildCheckReport(makeFindings({ urls: [makeUrl(`${SITE}/a`, change)] })).sitemap).toEqual([]);
	});

	it("keeps a page that names itself as its main address, and XHTML", () => {
		const urls = [makeUrl(`${SITE}/a`, { canonicalUrl: `${SITE}/a`, contentType: "application/xhtml+xml" })];
		expect(buildCheckReport(makeFindings({ urls })).sitemap).toHaveLength(1);
	});

	it.each(["x", "ftp://site.test/a", "javascript:alert(1)"])("leaves out '%s', which is no web address", (url) => {
		expect(buildCheckReport(makeFindings({ urls: [makeUrl(url)] })).sitemap).toEqual([]);
	});

	it("leaves out an address of 2,048 characters or more", () => {
		const getUrl = (length: number): string => `${SITE}/`.padEnd(length, "x");
		const urls = [makeUrl(getUrl(2047)), makeUrl(getUrl(2048))];
		expect(buildCheckReport(makeFindings({ urls })).sitemap.map(({ url }) => url.length)).toEqual([2047]);
	});
});

describe("renderSitemaps", () => {
	it("writes the pages as sitemaps.org describes", () => {
		const files = readFiles(renderSitemaps(makePages(`${SITE}/?a=1&b='2'`), [`${SITE}/`], false));
		expect(files).toEqual({
			"sitemap.xml":
				'<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
				"<url><loc>https://site.test/?a=1&amp;b=&#39;2&#39;</loc></url>\n</urlset>\n",
		});
	});

	it("says when pages may be missing", () => {
		const [xml] = Object.values(readFiles(renderSitemaps([], [], true)));
		const comment = /<!--(.*?)-->/.exec(xml)?.[1];
		expect(comment).toContain("Not complete");
		// XML doesn't allow this inside a comment.
		expect(comment).not.toContain("--");
	});

	it("keeps hostile text inside its element", () => {
		const [xml] = Object.values(readFiles(renderSitemaps(makePages(`${SITE}/</loc><evil/>]]>\u0000`), [], false)));
		expect(xml).not.toContain("<evil");
		expect(xml).not.toContain("\u0000");
	});

	it.each([
		["addresses", { urls: 2, bytes: 1e6 }],
		["bytes", { urls: 1000, bytes: 230 }],
	])("splits past the limit of %s, with an index", (_name, limits) => {
		const urls = ["a", "b", "c", "d", "e"].map((name) => `${SITE}/${name}`);
		const files = readFiles(renderSitemaps(makePages(...urls), [`${SITE}/`], false, limits));
		const { "sitemap.xml": index, ...parts } = files;
		expect(index).toContain("<sitemapindex ");
		expect(findAddresses(index)).toEqual(Object.keys(parts).map((name) => `${SITE}/${name}`));
		expect(Object.keys(parts)).toEqual(["sitemap-1.xml", "sitemap-2.xml", "sitemap-3.xml"]);
		expect(Object.values(parts).flatMap(findAddresses)).toEqual(urls);
		for (const part of Object.values(parts)) expect(part.length).toBeLessThanOrEqual(limits.bytes);
	});

	it("keeps exactly 50,000 pages in one file, and splits one more", () => {
		const urls = Array.from({ length: 50_001 }, (_item, i) => `${SITE}/${i}`);
		expect(renderSitemaps(makePages(...urls.slice(1)), [], false)).toHaveLength(1);
		expect(renderSitemaps(makePages(...urls), [], false)).toHaveLength(3);
	});

	it("gives each site a file of its own, and the start address's site sitemap.xml", () => {
		const pages = makePages("https://a.test/", "https://docs.site.test/", `${SITE}/`, "http://[::1]:8080/");
		const files = readFiles(renderSitemaps(pages, [`${SITE}/x`], false));
		expect(Object.fromEntries(Object.entries(files).map(([name, xml]) => [name, findAddresses(xml)]))).toEqual({
			"sitemap.xml": [`${SITE}/`],
			"sitemap-a.test.xml": ["https://a.test/"],
			"sitemap-docs.site.test.xml": ["https://docs.site.test/"],
			"sitemap-___1__8080.xml": ["http://[::1]:8080/"],
		});
	});

	it("follows a start address from http to https", () => {
		const pages = makePages("https://a.test/", `${SITE}/`);
		const files = readFiles(renderSitemaps(pages, ["http://site.test/"], false));
		expect(findAddresses(files["sitemap.xml"])).toEqual([`${SITE}/`]);
	});

	it("never gives two sites the same file", () => {
		const pages = makePages(`${SITE}/`, "http://b.test/", "https://b.test/");
		const names = renderSitemaps(pages, [`${SITE}/`], false).map(({ name }) => name);
		expect(names).toEqual(["sitemap.xml", "sitemap-b.test.xml", "sitemap-b.test_2.xml"]);
	});

	it.each([
		["after", ["https://a.test/1", "https://a.test/2", "https://a.test/3", "https://a.test-1/"]],
		["before", ["https://a.test-1/", "https://a.test/1", "https://a.test/2", "https://a.test/3"]],
	])("keeps a split site's parts apart from a site that comes %s it with such a name", (_name, urls) => {
		const rendered = renderSitemaps(makePages(`${SITE}/`, ...urls), [`${SITE}/`], false, { urls: 2, bytes: 1e6 });
		const files = readFiles(rendered);
		expect(Object.keys(files)).toHaveLength(rendered.length);
		// The index names the site's own parts, whatever they are called.
		const partNames = findAddresses(files["sitemap-a.test.xml"]).map((url) => url.replace("https://a.test/", ""));
		expect(partNames.flatMap((name) => findAddresses(files[name]))).toEqual(
			urls.filter((url) => url.startsWith("https://a.test/")),
		);
		expect(Object.values(files).flatMap(findAddresses)).toContain("https://a.test-1/");
	});
});

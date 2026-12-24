import type { ExtractedPage, PageLink } from "../types/browser";

import { describe, expect, it } from "vitest";

import { findCssFileLinks, findPageLinks } from "./foundLinks";

const PAGE = "https://site.test/dir/page";

/** Make a page's content. */
function makeContent(changes: Partial<ExtractedPage>): ExtractedPage {
	return {
		url: PAGE,
		title: "",
		isNoindex: false,
		canonicalUrl: null,
		baseUrl: PAGE,
		links: [],
		styles: [],
		ids: new Set(),
		unreadableFrames: [],
		...changes,
	};
}

/** Make a link of the page. */
function makeLink(raw: string, changes: Partial<PageLink> = {}): PageLink {
	return { raw, kind: "link", tag: "a", text: "Text", rel: "", base: PAGE, frameUrl: PAGE, ...changes };
}

/** Find the links of site.test's page. */
function find(changes: Partial<ExtractedPage>, pageUrl = PAGE): ReturnType<typeof findPageLinks> {
	return findPageLinks(makeContent(changes), pageUrl, (url) => url.hostname === "site.test");
}

describe("findPageLinks", () => {
	it("resolves addresses against their document's base, and keeps the fragment", () => {
		const links = [makeLink("a#x"), makeLink("a", { base: "https://cdn.test/" }), makeLink("mailto:a@site.test")];
		const found = find({ links });

		expect(found.links.map(({ url }) => url.href)).toEqual([
			"https://site.test/dir/a#x",
			"https://cdn.test/a",
			"mailto:a@site.test",
		]);
		expect(found.links[0]).toMatchObject({ kind: "link", from: PAGE, text: "Text", tag: "a", isCss: false });
	});

	it("counts schemes that can't be requested, and keeps addresses that can't be read", () => {
		const links = [
			"tel:1",
			"TEL:2",
			"java\nscript:void(0)",
			`data:image/png;base64,${"A".repeat(1000)}`,
			"http://a b/",
		];
		const found = find({ links: links.map((raw) => makeLink(raw)) });

		expect(found).toEqual({
			links: [],
			invalid: [{ raw: "http://a b/", from: PAGE, text: "Text" }],
			ignoredSchemes: ["tel:", "tel:", "javascript:", "data:"],
		});
	});

	it("knows style sheets by their rel, their extension, and an import", () => {
		const links = [
			makeLink("a", { kind: "asset", tag: "link", rel: "alternate stylesheet" }),
			makeLink("b.css?v=1", { kind: "asset", tag: "link", rel: "preload" }),
			makeLink("c.css"),
			makeLink("d.png", { kind: "asset", tag: "img" }),
		];
		const styles = [{ css: '@import "e"; a { b: url(f.png) }', isAttribute: false, base: PAGE, frameUrl: PAGE }];

		expect(find({ links, styles }).links.map(({ url, isCss }) => [url.pathname, isCss])).toEqual([
			["/dir/a", true],
			["/dir/b.css", true],
			["/dir/c.css", false],
			["/dir/d.png", false],
			["/dir/e", true],
			["/dir/f.png", false],
		]);
	});

	it("files links under the frame they are in, and leaves out frames of other sites", () => {
		const links = [
			makeLink("1", { frameUrl: "https://site.test/frame#x" }),
			makeLink("2", { frameUrl: "https://adverts.test/" }),
			makeLink("3", { frameUrl: "about:srcdoc" }),
		];
		const styles = [{ css: "a { b: url(4) }", isAttribute: true, base: PAGE, frameUrl: "https://adverts.test/" }];

		expect(find({ links, styles }).links.map(({ url, from }) => [url.pathname, from])).toEqual([
			["/dir/1", "https://site.test/frame"],
			["/dir/3", PAGE],
		]);
	});

	it("files links under the address that answered, when a script shows another one", () => {
		const url = "https://site.test/app/home";
		const links = [makeLink("1", { frameUrl: url })];

		expect(find({ url, links }).links[0].from).toBe(PAGE);
	});

	it("uses the page's address when a frame has no base to be relative to", () => {
		const links = [makeLink("1", { base: "about:blank", frameUrl: "about:blank" })];

		expect(find({ links }).links[0].url.href).toBe("https://site.test/dir/1");
	});
});

describe("findCssFileLinks", () => {
	it("resolves against the style sheet", () => {
		const { links, invalid } = findCssFileLinks(
			"a { b: url(../a.png); c: url(http://[) }",
			"https://site.test/css/x.css",
		);

		expect(links).toMatchObject([{ from: "https://site.test/css/x.css", tag: "css", kind: "asset", isCss: false }]);
		expect(links[0].url.href).toBe("https://site.test/a.png");
		expect(invalid).toEqual([{ raw: "http://[", from: "https://site.test/css/x.css", text: "" }]);
	});
});

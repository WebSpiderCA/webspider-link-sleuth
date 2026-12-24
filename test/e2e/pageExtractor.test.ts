import type { BrowserSession, ExtractedPage } from "../../src/types/browser";
import type { FixtureSite } from "../fixtures/fixtureSite";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { extractPage } from "../../src/lib/pageExtractor";
import { loadPage } from "../../src/lib/pageLoader";
import { PagePool } from "../../src/lib/pagePool";
import { startFixtureSite } from "../fixtures/fixtureSite";
import { addSamplePages, makePage } from "../fixtures/sampleSite";
import { startTestBrowser } from "../fixtures/testBrowser";

const TIMEOUT_MS = 20_000;

let site: FixtureSite;
let session: BrowserSession;
let pool: PagePool;

beforeAll(async () => {
	site = await startFixtureSite();
	session = await startTestBrowser();
	pool = new PagePool(session.context, 4);
});

afterAll(async () => {
	await session?.close();
	await site?.close();
});

/** Open a path of the site and read it. */
async function extract(path: string): Promise<ExtractedPage> {
	return pool.run(async (page) => {
		await loadPage(page, site.getUrl(path), { timeoutMs: TIMEOUT_MS });
		return extractPage(page, { timeoutMs: TIMEOUT_MS });
	});
}

/** Read a page made of this body and head. */
async function extractHtml(body: string, head = ""): Promise<ExtractedPage> {
	site.add("/page.html", makePage("Page", body, head));
	return extract("/page.html");
}

/** Get each link as "tag kind raw". */
function describeLinks({ links }: ExtractedPage): string[] {
	return links.map(({ tag, kind, raw }) => `${tag} ${kind} ${raw}`).sort();
}

describe("extractPage", () => {
	it("finds every kind of link", async () => {
		const content = await extractHtml(
			`<a href="/a">A</a><map><area href="/area"></map>
<img src="/img" srcset="/img1 1x, /img,2 2x"><picture><source srcset="/source1 100w"><img alt=""></picture>
<video src="/video" poster="/poster"><source src="/source"><track src="/track"></video><audio src="/audio"></audio>
<embed src="/embed"><object data="/object"></object><input type="IMAGE" src="/input"><input src="/no">
<iframe src="/iframe"></iframe><table background="/table"><tr><td background="/td"></td></tr></table>
<svg><a xlink:href="/svg-a"><text>S</text></a><image href="/svg-image"/><use xlink:href="/sprite.svg#x"/>
<use href="#local"/><filter><feImage href="/svg-fe"/></filter></svg><script src="/script"></script>`,
			`<link rel="stylesheet" href="/css"><link rel="canonical" href="/no"><link rel="Next" href="/next">
<link rel="preload" as="image" imagesrcset="/pre1 1x, /pre2 2x"><meta http-equiv="Refresh" content="600; url=/refresh">`,
		);

		expect(describeLinks(content)).toEqual(
			[
				"a link /a",
				"a link /svg-a",
				"area link /area",
				"audio asset /audio",
				"background asset /table",
				"background asset /td",
				"embed asset /embed",
				"feImage asset /svg-fe",
				"iframe frame /iframe",
				"image asset /svg-image",
				"img asset /img",
				"img:srcset asset /img1",
				"img:srcset asset /img,2",
				"input asset /input",
				"link asset /css",
				"link link /next",
				"link:imagesrcset asset /pre1",
				"link:imagesrcset asset /pre2",
				"meta-refresh link /refresh",
				"object asset /object",
				"script asset /script",
				"source asset /source",
				"source:srcset asset /source1",
				"track asset /track",
				"use asset /sprite.svg#x",
				"video asset /video",
				"video:poster asset /poster",
			].sort(),
		);
	});

	it("finds a frame set's frames", async () => {
		site.add("/frames.html", "<title>Frames</title><frameset cols='*'><frame src='/inner.html'></frameset>");
		site.add("/inner.html", makePage("Inner", "<a href='/from-inner'>Inner</a>"));

		expect(describeLinks(await extract("/frames.html"))).toEqual(["a link /from-inner", "frame frame /inner.html"]);
	});

	it("gives a link's text, or its picture's or its title", async () => {
		const { links } = await extractHtml(
			`<a href="/1"> Two
 words </a><a href="/2"> <img alt="Picture"></a><a href="/3" title="Title"> </a><a href="/4"></a>
<a href="/5">${"x".repeat(199)}😀</a>`,
		);

		expect(links.map((link) => link.text)).toEqual(["Two words", "Picture", "Title", "", "x".repeat(199)]);
	});

	it("keeps addresses as they are written, without the space around them", async () => {
		const { links } = await extractHtml(`<a href=" /a b?x=1&amp;y=é
">A</a><a href="HTTP://Bad Host/">B</a><a href="javascript:void(0)">C</a><a href=" ">D</a>`);

		expect(links.map((link) => link.raw)).toEqual(["/a b?x=1&y=é", "HTTP://Bad Host/", "javascript:void(0)"]);
	});

	it("gives the base address a page sets", async () => {
		const content = await extractHtml('<a href="post.html">Post</a>', '<base href="/blog/">');

		expect(content.baseUrl).toBe(site.getUrl("/blog/"));
		expect(content.links[0]).toMatchObject({ base: site.getUrl("/blog/"), frameUrl: site.getUrl("/page.html") });
	});

	it("reads frames, of other sites too, with their own base", async () => {
		site.add("/other/frame.html", makePage("Frame", `<a href="x.html">X</a><p id="inner" style="color: red">P</p>`));
		const otherUrl = site.getOtherSiteUrl("/other/frame.html");
		const content = await extractHtml(
			`<iframe src="${otherUrl}"></iframe><iframe srcdoc="<a href='/in-srcdoc'>S</a>"></iframe>`,
		);

		expect(content.links).toMatchObject([
			{ tag: "iframe", raw: otherUrl, base: site.getUrl("/page.html") },
			{ raw: "x.html", base: otherUrl, frameUrl: otherUrl },
			{ raw: "/in-srcdoc", base: site.getUrl("/page.html"), frameUrl: "about:srcdoc" },
		]);
		expect(content.styles).toEqual([{ css: "color: red", isAttribute: true, base: otherUrl, frameUrl: otherUrl }]);
		expect(content.title).toBe("Page");
		expect([...content.ids]).not.toContain("inner");
		expect(content.unreadableFrames).toEqual([]);
	});

	it("gives each link the address of the document it was in, although its frame moves on meanwhile", async () => {
		// Asking for its title starts it. The main page takes longer to read than the frame takes to move.
		const slowly = "get() { const end = Date.now() + 1000; while (Date.now() < end); return 'Page'; }";
		const moving = "get() { setTimeout(() => { location.href = '/moved.html'; }); return 'Frame'; }";
		const otherUrl = site.getOtherSiteUrl("/moving.html");
		site.add("/moved.html", makePage("Moved", ""));
		site.add(
			"/moving.html",
			makePage("Moving", `<a href="x">X</a><script>Object.defineProperty(document, "title", { ${moving} });</script>`),
		);
		const { links } = await extractHtml(
			`<iframe src="${otherUrl}"></iframe><script>Object.defineProperty(document, "title", { ${slowly} });</script>`,
		);

		expect(links[1]).toMatchObject({ raw: "x", base: otherUrl, frameUrl: otherUrl });
	});

	it("names a frame that can't be read", async () => {
		site.add("/private.html", { body: makePage("Private", ""), headers: { "x-frame-options": "DENY" } });
		const content = await extractHtml('<iframe src="/private.html"></iframe><a href="/a">A</a>');

		expect(describeLinks(content)).toEqual(["a link /a", "iframe frame /private.html"]);
		expect(content.unreadableFrames).toHaveLength(1);
	});

	it("isn't held up by a frame that never arrives", async () => {
		site.add("/hang", { delayMs: 120_000 });
		site.add("/page.html", makePage("Page", '<iframe src="/hang"></iframe><a href="/a">A</a>'));
		const startedAt = performance.now();
		const content = await pool.run(async (page) => {
			await loadPage(page, site.getUrl("/page.html"), { timeoutMs: 1500 });
			return extractPage(page, { timeoutMs: 60_000 });
		});

		expect(describeLinks(content)).toEqual(["a link /a", "iframe frame /hang"]);
		expect(performance.now() - startedAt).toBeLessThan(15_000);
	});

	it("reads open shadow roots, inside each other too", async () => {
		const { links, styles } = await extractHtml(`<div id="host"></div><script>
const outer = document.getElementById("host").attachShadow({ mode: "open" });
outer.innerHTML = '<style>p { color: red }</style><a href="/outer">Outer</a><div></div>';
outer.querySelector("div").attachShadow({ mode: "open" }).innerHTML = '<a href="/inner">Inner</a>';
</script>`);

		expect(links.map((link) => link.raw)).toEqual(["/outer", "/inner"]);
		expect(styles.map((style) => style.css)).toEqual(["p { color: red }"]);
	});

	it("finds links that scripts add", async () => {
		const script = `setTimeout(() => { document.body.innerHTML += '<a href="/added">Added</a>'; }, 100)`;

		expect(describeLinks(await extractHtml(`<script>${script}</script>`))).toEqual(["a link /added"]);
	});

	it("collects styles and the places a fragment can lead to", async () => {
		const { styles, ids } = await extractHtml(
			`<p id="one" style="background: url(a.png)">P</p><a name="two"></a><p id="é"></p>
<form id="form" name="title"><input name="id"></form>`,
			"<style>h1 { color: red }</style><style> </style>",
		);

		expect(styles.map((style) => [style.css, style.isAttribute])).toEqual([
			["h1 { color: red }", false],
			["background: url(a.png)", true],
		]);
		expect([...ids]).toEqual(["one", "é", "form", "two"]);
	});

	it.each([
		["", "", { isNoindex: false, canonicalUrl: null }],
		[
			`<meta name="Robots" content="NOFOLLOW, NoIndex"><link rel="Canonical" href="../main?a=1#part">`,
			"",
			{ isNoindex: true, canonicalUrl: "/main?a=1" },
		],
		[
			`<base href="/base/"><meta name="robots" content="follow"><link rel="canonical alternate" href=" main ">`,
			"",
			{ isNoindex: false, canonicalUrl: "/base/main" },
		],
		[
			`<link rel="canonical" href="http://"><meta name="googlebot" content="noindex">`,
			"",
			{ isNoindex: false, canonicalUrl: null },
		],
		["", `<svg><meta name="robots" content="none"/></svg>`, { isNoindex: true, canonicalUrl: null }],
	])("reads what the page tells search engines: %s", async (head, body, expected) => {
		const { isNoindex, canonicalUrl } = await extractHtml(body, head);

		expect({ isNoindex, canonicalUrl: canonicalUrl?.replace(site.getUrl(""), "") ?? null }).toEqual(expected);
	});

	it("gives the address the document has when it is read", async () => {
		expect((await extractHtml("", "<script>history.pushState({}, '', '/shown#x');</script>")).url).toBe(
			site.getUrl("/shown#x"),
		);
	});

	it("gives empty lists for an empty page", async () => {
		site.add("/empty.html", "");

		expect(await extract("/empty.html")).toEqual({
			url: site.getUrl("/empty.html"),
			isNoindex: false,
			canonicalUrl: null,
			title: "",
			baseUrl: site.getUrl("/empty.html"),
			links: [],
			styles: [],
			ids: new Set(),
			unreadableFrames: [],
		});
	});

	it("fails when the page goes away while it is read, instead of finding no links", async () => {
		site.add("/a.html", makePage("A", '<a href="/a">A</a>'));
		const reading = pool.run(async (page) => {
			await loadPage(page, site.getUrl("/a.html"), { timeoutMs: TIMEOUT_MS });
			await page.close();
			return extractPage(page, { timeoutMs: TIMEOUT_MS });
		});

		await expect(reading).rejects.toThrow("closed");
	});
});

describe("the sample site", () => {
	it("has a home page with every link a crawl needs, and pictures that load", async () => {
		addSamplePages(site);
		const pictures = await pool.run(async (page) => {
			await loadPage(page, site.getUrl("/"), { timeoutMs: TIMEOUT_MS });
			return page.evaluate(() => [...document.images].map((image) => image.naturalWidth));
		});
		const raws = (await extract("/")).links.map((link) => link.raw);

		expect(pictures).toEqual([1, 0]);
		expect(raws).toEqual(
			expect.arrayContaining(["/about.html", "/late.html", "/from-frame.html", "/img/logo,wide.png", "/missing.html"]),
		);
	});

	it("keeps an older character set readable", async () => {
		const { title, links } = await extract("/old-letters.html");

		expect([title, links[0].text]).toEqual(["Café", "Déjà vu"]);
	});
});

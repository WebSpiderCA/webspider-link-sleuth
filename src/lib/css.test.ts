import { describe, expect, it } from "vitest";

import { findCssLinks, replaceCssLinks } from "./css";

/** More than the slowest computer needs for one pass over each hostile text, and far less than a quadratic scan. */
const MAX_SCAN_MS = 10_000;
/** The length of each hostile text. */
const HOSTILE_LENGTH = 1_000_000;

/** Get the addresses in CSS. */
function findUrls(css: string): string[] {
	return findCssLinks(css).map((link) => link.url);
}

/** Check that CSS has these links, and that it comes back as it was when each is replaced and put back. */
function expectUrls(css: string, urls: string[]): void {
	expect(findUrls(css), css).toEqual(urls);
	const replaced = replaceCssLinks(css, (link) => `new/${link.url}`);
	expect(findUrls(replaced), replaced).toEqual(urls.map((url) => `new/${url}`));
}

describe("findCssLinks", () => {
	it("finds url() with either quote and without", () => {
		expectUrls("a{background:url(a.png)}", ["a.png"]);
		expectUrls(`a{background:url("a.png"),url('b.png')}`, ["a.png", "b.png"]);
		expectUrls("a{background:URL( \n\ta.png\r\n )}", ["a.png"]);
		expectUrls(`a{background:url(  "a b.png"  )}`, ["a b.png"]);
		expectUrls("background:url(a.png)", ["a.png"]);
	});

	it("finds both forms of @import, and says so", () => {
		expect(findCssLinks(`@import "a";@IMPORT url(b) print;@import url("c");d{e:url(f)}`)).toMatchObject([
			{ url: "a", isImport: true },
			{ url: "b", isImport: true },
			{ url: "c", isImport: true },
			{ url: "f", isImport: false },
		]);
		expectUrls(`@import/**/'a.css'layer(x);@import /* "no.css" */ /**/ "b.css";`, ["a.css", "b.css"]);
	});

	it("decodes escapes", () => {
		expectUrls("a{b:url(a\\(1\\)\\ c.png)}", ["a(1) c.png"]);
		expectUrls(`a{b:url("a\\"b\\27 c\\000064e.png")}`, [`a"b'cde.png`]);
		expectUrls("a{b:url(\\61\r\nb.png)}", ["ab.png"]);
		expectUrls(`a{b:url("one\\\ntwo\\\r\nthree")}`, ["onetwothree"]);
		expectUrls("a{b:url(\\1F600 .png)}", ["😀.png"]);
		expectUrls("a{b:url(\\0\\d800\\110000 x)}", ["\ufffd\ufffd\ufffdx"]);
		expectUrls(`a{b:u\\72 l(a.png)}@\\69mport "b.css";`, ["a.png", "b.css"]);
	});

	it("reads a backslash at the very end as Chrome does", () => {
		expectUrls("a{b:url(c\\", ["c\ufffd"]);
		expectUrls(`a{b:url("c\\`, ["c"]);
	});

	it("finds the plain strings in image-set()", () => {
		expectUrls(`a{b:image-set("a.png" 1x, url(b.png) 2x, "c.avif" type("image/avif"))}`, ["a.png", "b.png", "c.avif"]);
		expectUrls(`a{b:-webkit-image-set('a.png' 1x);content:"b.png"}`, ["a.png"]);
	});

	it("ignores comments and strings that look like links", () => {
		expectUrls(`/* url(a.png) @import "b"; */ a{content:"url(c.png)";d:'@import "e"'}`, []);
		expectUrls(`a{content:"/*"} b{c:url(d.png)} /**/`, ["d.png"]);
		expectUrls("a{b:url(/*c.png)} d{e:url(f*/g.png)}", ["/*c.png", "f*/g.png"]);
		expectUrls("/* never closed url(a.png)", []);
	});

	it("ignores names that only end in url or start with import", () => {
		expectUrls(`a{b:my-url(c);d:#url(e);f:1url(g);h:-url(i);j:url (k)}@imported "l";@my-import "m";`, []);
	});

	it("ignores addresses that name no other file", () => {
		expectUrls(`a{b:url();c:url("");d:url(#e);f:url("data:image/png;base64,AA==");g:url( DATA:,x )}`, []);
	});

	it("ignores namespaces, and goes on after them", () => {
		expectUrls(`@namespace url(http://a.example/);@namespace svg "http://b.example/";c{d:url(e.png)}`, ["e.png"]);
	});

	it("skips what browsers discard as invalid, and goes on after it", () => {
		expectUrls(`a{b:url(c d.png)} e{f:url(g"h)} i{j:url(k(l)} m{n:url(o\\) p)} q{r:url(s.png)}`, ["s.png"]);
		expectUrls(`a{b:url("c\n)} e{f:url(g.png)}`, ["g.png"]);
	});

	it("accepts a link that the end of the CSS cuts short", () => {
		for (const css of ["a{b:url(c.png", "a{b:url(c.png  ", `a{b:url("c.png`, `@import "c.png`, `a{b:url("c.png\\`]) {
			expectUrls(css, ["c.png"]);
		}
	});
});

describe("replaceCssLinks", () => {
	it("keeps everything outside the replaced links byte for byte", () => {
		const css = `\ufeff@charset "x";\r\n/* é */ A{ b : URL( a.png ) ;c:url('b.png')}\f\n@import  'c.css'  print;;}} "`;
		expect(replaceCssLinks(css, () => null)).toBe(css);
		expect(replaceCssLinks(css, (link) => link.url)).toBe(css);
		expect(replaceCssLinks(css, (link) => (link.url === "b.png" ? null : "x"))).toBe(
			`\ufeff@charset "x";\r\n/* é */ A{ b : URL( "x" ) ;c:url('b.png')}\f\n@import  "x"  print;;}} "`,
		);
	});

	it("writes any address so that it is read back the same", () => {
		const addresses = [
			"a (1).png",
			"it's.png",
			'say "hi".png',
			"back\\slash.png",
			"line\nbreak\r\n\f.png",
			")}*{color:red}",
			"</style><script>alert(1)</script>",
			"\\",
			"*/ é 😀 a",
		];
		for (const address of addresses) {
			for (const css of ["a{b:url(x) c}", "a{b:url('x') c}", `@import "x"c;`, "a{b:url(x"]) {
				const replaced = replaceCssLinks(css, () => address);
				expect(findUrls(replaced), replaced).toEqual([address]);
				expect(replaced).not.toContain("</style");
			}
		}
	});

	it("isn't slow on crafted CSS", () => {
		const parts = [
			...[
				"url(",
				"url(a",
				"url( ",
				'url("',
				"url('a\n",
				"@import ",
				"@import/*",
				"/*",
				"/**/",
				"*/",
				'"',
				"\\",
				"\\a ",
			],
			...["(", ")", "a-", "-", "1", "#", "@", "@namespace ", 'image-set("a"', "url(a)", " ", "\0", "<!--", "u\\72"],
		];
		const startedAt = performance.now();
		for (const part of parts) {
			const css = part.repeat(Math.ceil(HOSTILE_LENGTH / part.length));
			expect(replaceCssLinks(css, () => null) === css, part).toBe(true);
		}
		expect(performance.now() - startedAt).toBeLessThan(MAX_SCAN_MS);
	}, 30_000);
});

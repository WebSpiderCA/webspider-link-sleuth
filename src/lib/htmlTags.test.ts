import { describe, expect, it } from "vitest";

import { readTags } from "./htmlTags";

/** Get the names of the tags in a page. */
function getNames(html: string, isScriptingOn?: boolean): string[] {
	return readTags(html, isScriptingOn).map(({ name }) => name);
}

describe("readTags", () => {
	it("gives the places of tags and attributes in the text, line ends and odd spaces included", () => {
		const html = "<!-- é😀 -->\r\n<P\r\n Title = 'a\r\n&amp;b'\tHidden\r\n>\r\n<IMG SRC=x.png/>";
		const [paragraph, image] = readTags(html);

		expect(html.slice(paragraph.start, paragraph.end)).toBe("<P\r\n Title = 'a\r\n&amp;b'\tHidden\r\n>");
		const title = paragraph.attributes.get("title")!;
		expect(title.value).toBe("a\n&b");
		expect(html.slice(title.start, title.end)).toBe("Title = 'a\r\n&amp;b'");
		const hidden = paragraph.attributes.get("hidden")!;
		expect(html.slice(hidden.start, hidden.end)).toBe("Hidden");
		const source = image.attributes.get("src")!;
		expect(html.slice(source.start, source.end)).toBe("SRC=x.png/");
	});

	it("takes an equals sign without a value as a part of its attribute", () => {
		const getTexts = (html: string): string[] =>
			[...readTags(html)[0].attributes.values()].map(({ start, end }) => html.slice(start, end));

		expect(getTexts("<a href=>")).toEqual(["href="]);
		expect(getTexts("<a id=x HREF \r\n= >")).toEqual(["id=x", "HREF \r\n="]);
		// Here it starts the name of the next one.
		expect(getTexts("<a id=x =y>")).toEqual(["id=x", "=y"]);
		expect(getTexts("<a id='' =y>")).toEqual(["id=''", "=y"]);
		expect(getTexts("<a hidden id=x>")).toEqual(["hidden", "id=x"]);
	});

	it("uses the first of two attributes with one name", () => {
		const html = "<a href=1 HREF=2>";
		const href = readTags(html)[0].attributes.get("href")!;
		expect(html.slice(href.start, href.end)).toBe("href=1");
	});

	it("doesn't take text for tags", () => {
		expect(
			getNames("<!--<a>--><script>'<b>'</script><style><c></style><title><d></title><textarea><e></textarea><xmp><f>"),
		).toEqual(["script", "style", "title", "textarea", "xmp"]);
	});

	it("finds tags wherever they end up in the page", () => {
		expect(getNames("<template><img></template>")).toEqual(["template", "img"]);
		expect(getNames("<select><option><img></select>")).toEqual(["select", "option", "img"]);
		expect(getNames("<body><p><body class=x>")).toEqual(["body", "p", "body"]);
		expect(getNames("<frameset><frame src=x></frameset>")).toEqual(["frameset", "frame"]);
	});

	it("reads a <noscript> as text, or as tags for a browser without scripts", () => {
		const html = "<noscript><img></noscript>";
		const [noscript] = readTags(html);

		expect(getNames(html)).toEqual(["noscript"]);
		expect(html.slice(noscript.end, noscript.textEnd)).toBe("<img>");
		expect(getNames(html, false)).toEqual(["noscript", "img"]);
	});

	it("knows what is in SVG and in a template", () => {
		const tags = readTags("<svg><a></a></svg><a><template><a><template></template><a></template><a>");
		expect(tags.map((tag) => [tag.name, tag.isForeign, tag.isInTemplate])).toEqual([
			["svg", false, false],
			["a", true, false],
			["a", false, false],
			["template", false, false],
			["a", false, true],
			["template", false, true],
			["a", false, true],
			["a", false, false],
		]);
	});

	it("knows what is in a frameset, or after it", () => {
		const getFramed = (html: string): string[] =>
			readTags(html)
				.filter(({ isInFrameset }) => isInFrameset)
				.map(({ name }) => name);

		expect(getFramed("<base><frameset><base><frameset><frame></frameset></frameset><link>")).toEqual([
			"base",
			"frameset",
			"frame",
			"link",
		]);
		expect(getFramed("<p>x<frameset><base>")).toEqual([]);
	});

	it("knows HTML in and after SVG", () => {
		const tags = readTags("<svg><foreignObject><img></foreignObject><g><div><a><template><svg></template><a>");
		expect(tags.filter(({ isForeign }) => isForeign).map(({ name }) => name)).toEqual(["foreignobject", "g"]);
		expect(tags.at(-1)!.isInTemplate).toBe(false);
	});

	it("gives the text of a <style>, decoded in SVG", () => {
		const [, style, empty] = readTags("<svg><style>a &gt; b <![CDATA[&lt;]]></style><style/>text</svg>");

		expect(style.text).toBe("a > b &lt;");
		expect(empty.textEnd).toBe(empty.end);
		const [open] = readTags("<style>a{}");
		expect(open.textEnd).toBe(10);
	});

	it("isn't stopped by very deep nesting", () => {
		expect(readTags(`${"<div>".repeat(100_000)}<img>`)).toHaveLength(100_001);
	});
});

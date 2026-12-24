import { describe, expect, it } from "vitest";

import { convertText, getNamingType, getTextKind } from "./mirrorTexts";

const URL_A = "https://site.test/a";
const CONTEXT = {
	url: URL_A,
	localPath: "site.test/a.html",
	savedPaths: new Map([
		[URL_A, "site.test/a.html"],
		["https://site.test/b", "site.test/b.html"],
	]),
};
const MARK = "\ufeff";

/** Read bytes as UTF-8, with the mark. */
function toText(bytes: Uint8Array): string {
	return Buffer.from(bytes).toString("utf8");
}

describe("getTextKind", () => {
	it("goes by the type the site gives, then by how the file is used", () => {
		expect(getTextKind({ url: URL_A, isCss: true }, "text/html; charset=x")).toBe("html");
		expect(getTextKind({ url: URL_A, isCss: true }, "text/plain")).toBe("css");
		expect(getTextKind({ url: URL_A, isCss: false }, "text/css")).toBe("css");
		expect(getTextKind({ url: URL_A, isCss: false }, "application/x-javascript")).toBe("script");
		expect(getTextKind({ url: `${URL_A}.js?v=1`, isCss: false }, "text/plain")).toBe("script");
		expect(getTextKind({ url: URL_A, isCss: false }, "application/json")).toBeNull();
	});
});

describe("getNamingType", () => {
	it("calls a style sheet one, whatever the site says", () => {
		expect(getNamingType("css", "text/plain; charset=utf-8")).toBe("text/css");
		expect(getNamingType("html", "Text/HTML; charset=utf-8")).toBe("text/html");
	});
});

describe("convertText", () => {
	it("rewrites the links of a page as the site sent it, in its own character set", () => {
		const bytes = Buffer.from('<meta charset="windows-1252"><a href="/b">\xe9</a>', "latin1");
		const result = convertText(
			bytes,
			{ kind: "html", contentType: "text/html", form: "sent", charset: "koi8-r" },
			CONTEXT,
		);
		expect(result.linkCount).toBe(1);
		expect(toText(result.bytes)).toBe(`${MARK}<meta charset="utf-8"><a href="b.html">é</a>`);
	});

	it("reads a page from Chrome as UTF-8, whatever its label says", () => {
		const bytes = Buffer.from('<meta charset="windows-1252">é');
		const info = { kind: "html", contentType: "text/html; charset=utf-8", form: "shown", charset: undefined } as const;
		expect(toText(convertText(bytes, info, CONTEXT).bytes)).toBe(`${MARK}<meta charset="utf-8">é`);
	});

	it("reads XHTML that doesn't say its character set as UTF-8, whatever links to it is in", () => {
		const info = { kind: "html", contentType: "application/xhtml+xml", form: "sent", charset: "koi8-r" } as const;
		expect(toText(convertText(Buffer.from("<p>é</p>"), info, CONTEXT).bytes)).toBe(`${MARK}<p>é</p>`);
		const latin = Buffer.from('<?xml version="1.0" encoding="iso-8859-1"?><p>\xe9</p>', "latin1");
		expect(toText(convertText(latin, info, CONTEXT).bytes)).toContain("<p>é</p>");
	});

	it("only changes the character set when links stay as they are", () => {
		const bytes = Buffer.from('<a href="/b">\xe9</a>', "latin1");
		const info = { kind: "html", contentType: "text/html", form: "sent", charset: undefined } as const;
		expect(toText(convertText(bytes, info, null).bytes)).toBe(`${MARK}<a href="/b">é</a>`);
	});

	it("reads scripts and style sheets in their page's character set, and leaves scripts' addresses alone", () => {
		const script = Buffer.from('go("/b", "\xc4")', "latin1");
		const info = { contentType: "", form: "sent", charset: "windows-1251" } as const;
		expect(toText(convertText(script, { ...info, kind: "script" }, CONTEXT).bytes)).toBe(`${MARK}go("/b", "Д")`);
		const css = Buffer.from('a { background: url(/b); content: "\xc4" }', "latin1");
		expect(toText(convertText(css, { ...info, kind: "css" }, CONTEXT).bytes)).toContain('content: "Д"');
	});
});

import { describe, expect, it } from "vitest";

import { decodeText, encodeText, isUtf8Label, setContentTypeCharset, setCssCharset, setXmlCharset } from "./charset";

/** Longer than the part of a page in which a label always counts. */
const FILLER = "x".repeat(1100);

/** Make bytes from a text with one character for each byte. */
function toBytes(text: string): Uint8Array {
	return Buffer.from(text, "latin1");
}

/** Get the character set a page is read in. */
function getCharset(html: string, contentType = "text/html"): string {
	return decodeText(toBytes(html), { kind: "html", contentType }).charset;
}

describe("decodeText", () => {
	it("reads the character set of the header", () => {
		expect(decodeText(toBytes("\xcf\xf0"), { kind: "html", contentType: 'text/html;Charset="Windows-1251"' })).toEqual({
			text: "Пр",
			charset: "windows-1251",
		});
	});

	// Compared with Chrome too, in the end-to-end test.
	it.each([
		['text/html; charset=" koi8-r "', "koi8-r"],
		['text/html; charset="koi8-r', "koi8-r"],
		['text/html; charset="koi8-r;x"', "windows-1252"],
		['text/html; charset=""', "windows-1252"],
		["text/html; charset='koi8-r'", "windows-1252"],
	])("reads the quotes in a header as Chrome does: %s", (contentType, charset) => {
		expect(getCharset("<p>", contentType)).toBe(charset);
	});

	it("puts a byte order mark before the header, and leaves it out of the text", () => {
		const options = { kind: "html", contentType: "text/html; charset=koi8-r" } as const;

		expect(decodeText(toBytes("\xef\xbb\xbf\xc3\xa9"), options)).toEqual({ text: "é", charset: "utf-8" });
		expect(decodeText(toBytes("\xff\xfe\xe9\0"), options)).toEqual({ text: "é", charset: "utf-16le" });
		expect(decodeText(toBytes("\xfe\xff\0\xe9"), options)).toEqual({ text: "é", charset: "utf-16be" });
	});

	it("puts the header before the page's label", () => {
		expect(getCharset("<meta charset=latin1>", "text/html; charset=koi8-r")).toBe("koi8-r");
	});

	// Each of these was compared with Chrome: test/e2e/mirrorLinks.test.ts does it again.
	it.each([
		["<meta charset=windows-1251>", "windows-1251"],
		['<META content="text/html; charset = koi8-r" HTTP-EQUIV=Content-Type>', "koi8-r"],
		[`<title>${FILLER}</title><meta charset=koi8-r>`, "koi8-r"],
		[`<title>${FILLER}</title><p><meta charset=koi8-r>`, "windows-1252"],
		["<meta charset=nonsense><meta charset=koi8-r>", "koi8-r"],
		['<!--<meta charset=koi8-r>--><script>"<meta charset=koi8-r>"</script>', "windows-1252"],
		["<noscript><meta charset=koi8-r></noscript>", "koi8-r"],
		['<meta http-equiv=refresh content="1; charset=koi8-r">', "windows-1252"],
		["<meta charset=' koi8-r '>", "koi8-r"],
		[`<meta http-equiv=content-type content='x; charset=" koi8-r "'>`, "koi8-r"],
		[`<meta http-equiv=content-type content="x; charset=' koi8-r'">`, "koi8-r"],
		[`<meta http-equiv=content-type content='x; charset="koi8-r;x"'>`, "windows-1252"],
		["<meta charset=utf-16>", "utf-8"],
		["<meta charset=x-user-defined>", "windows-1252"],
		['<?xml version="1.0" encoding="koi8-r"?><p>', "koi8-r"],
		['<?xml version="1.0" encoding="koi8-r"?><meta charset=windows-1251>', "windows-1251"],
		['<?xml version="1.0" encoding=" koi8-r"?><p>', "windows-1252"],
		['<?xml version="1.0" encoding="koi8-r "?><p>', "windows-1252"],
		[`<?xml version="1.0" encoding="koi8-r'?><p>`, "windows-1252"],
	])("finds a page's own label as Chrome does: %s", (html, charset) => {
		expect(getCharset(html)).toBe(charset);
	});

	it("reads a page without a label as windows-1252, with its own characters", () => {
		const { text } = decodeText(toBytes("\x93\xe9\x80\x94"), { kind: "html", contentType: "" });
		expect(text).toBe("“é€”");
	});

	it("reads the @charset of CSS only in its exact form", () => {
		const read = (css: string): string => decodeText(toBytes(css), { kind: "css", contentType: "text/css" }).charset;

		expect(read('@charset "koi8-r";a{}')).toBe("koi8-r");
		expect(read("@charset 'koi8-r';a{}")).toBe("utf-8");
		expect(read(' @charset "koi8-r";a{}')).toBe("utf-8");
		expect(read('@charset "utf-16";a{}')).toBe("utf-8");
		expect(read('@charset " koi8-r";a{}')).toBe("utf-8");
		expect(read('@charset "koi8-r ";a{}')).toBe("utf-8");
	});

	it("uses the page's character set for its scripts and styles", () => {
		const options = { contentType: "text/javascript", fallbackCharset: "windows-1251" };

		expect(decodeText(toBytes("\xcf"), { ...options, kind: "other" }).text).toBe("П");
		expect(decodeText(toBytes('@charset "koi8-r";'), { ...options, kind: "css" }).charset).toBe("koi8-r");
		expect(decodeText(toBytes("\xc3\xa9"), { kind: "other", contentType: "" }).text).toBe("é");
	});

	it("passes over a character set nobody knows", () => {
		expect(getCharset("<meta charset=koi8-r>", "text/html; charset=nonsense")).toBe("koi8-r");
		expect(decodeText(toBytes("a"), { kind: "other", contentType: "", fallbackCharset: "nonsense" }).charset).toBe(
			"utf-8",
		);
	});

	it("doesn't fail on bytes that are wrong, or on none", () => {
		expect(decodeText(toBytes("a\xe9"), { kind: "other", contentType: "" }).text).toBe("a\ufffd");
		expect(decodeText(toBytes(""), { kind: "html", contentType: "" }).text).toBe("");
	});

	it("reads a part of a larger buffer", () => {
		const page = toBytes("<p>xx<meta charset=koi8-r>").subarray(5);
		expect(decodeText(page, { kind: "html", contentType: "" })).toEqual({
			text: "<meta charset=koi8-r>",
			charset: "koi8-r",
		});
	});
});

describe("encodeText", () => {
	it("puts a byte order mark before a text that needs one", () => {
		expect([...encodeText("é")]).toEqual([0xef, 0xbb, 0xbf, 0xc3, 0xa9]);
		expect([...encodeText("\ufeffé")]).toEqual([0xef, 0xbb, 0xbf, 0xc3, 0xa9]);
	});

	it("leaves plain ASCII as it is", () => {
		expect([...encodeText("ab")]).toEqual([0x61, 0x62]);
	});
});

describe("the labels", () => {
	it("are changed to UTF-8", () => {
		expect(setContentTypeCharset("text/html; charset=latin1; x=y")).toBe("text/html; charset=utf-8; x=y");
		expect(setContentTypeCharset("text/html; charset='latin1'")).toBe("text/html; charset='utf-8'");
		expect(setContentTypeCharset('text/html; charset=" latin1 "; x=y')).toBe('text/html; charset="utf-8"; x=y');
		expect(setXmlCharset(`<?xml version="1.0" encoding='latin1'?><html>`)).toBe(
			`<?xml version="1.0" encoding='utf-8'?><html>`,
		);
		expect(setCssCharset('@charset "latin1";a{}')).toBe('@charset "utf-8";a{}');
	});

	it("stay as they are when they say so already, or aren't there", () => {
		for (const text of ["text/html; charset=UTF8", "text/html", "text/html; charset="]) {
			expect(setContentTypeCharset(text)).toBe(text);
		}
		const html = '<p><?xml version="1.0" encoding="latin1"?>';
		expect(setXmlCharset(html)).toBe(html);
		expect(setCssCharset('a{} @charset "latin1";')).toBe('a{} @charset "latin1";');
	});

	it("can name UTF-8 in several ways", () => {
		expect(["utf-8", " UTF8 ", "unicode-1-1-utf-8", "latin1", ""].map(isUtf8Label)).toEqual([
			true,
			true,
			true,
			false,
			false,
		]);
	});
});

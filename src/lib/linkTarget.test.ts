import type { RewriteContext } from "../types/mirror";

import { describe, expect, it } from "vitest";

import { getFileBase, getFullAddress, getNewAddress } from "./linkTarget";

const CONTEXT: RewriteContext = {
	url: "https://example.com/docs/page",
	localPath: "example.com/docs/page.html",
	savedPaths: new Map([
		["https://example.com/docs/page", "example.com/docs/page.html"],
		["https://example.com/", "example.com/index.html"],
		["https://example.com/old", "example.com/index.html"],
		["https://example.com/a?b=1&c", "example.com/a__q-12345678.html"],
	]),
};
const BASE = getFileBase(CONTEXT);

/** Get what a link in the page becomes. */
function getAddress(raw: string, base = BASE): string | null {
	return getNewAddress(raw, base, CONTEXT)?.address ?? null;
}

describe("getNewAddress", () => {
	it.each([
		["/", "../index.html"],
		["https://example.com", "../index.html"],
		["//example.com/?", "../index.html"],
		["/old", "../index.html"],
		["\n ../#top ", "../index.html#top"],
		["/a?b=1&c#x y", "../a__q-12345678.html#x%20y"],
		["page", "page.html"],
		["https://user:secret@example.com/", "../index.html"],
	])("leads to the saved file: %s", (raw, address) => {
		expect(getNewAddress(raw, BASE, CONTEXT)).toEqual({ address, isLocal: true });
	});

	it.each([
		["other", "https://example.com/docs/other"],
		["/a?b=2#x", "https://example.com/a?b=2#x"],
		["//cdn.example.com/x.js", "https://cdn.example.com/x.js"],
		["https:other", "https://example.com/docs/other"],
	])("gives a full address when the target wasn't saved: %s", (raw, address) => {
		expect(getNewAddress(raw, BASE, CONTEXT)).toEqual({ address, isLocal: false });
	});

	it.each([
		"https://other.test/a b",
		"HTTPS://Other.test",
		"mailto:a@example.com",
		"javascript:void(0)",
		"data:text/plain,x",
		"tel:1",
		"http://",
		"http://a b/",
		"",
		"#",
		" #part",
	])("leaves alone what works already or isn't a web address: '%s'", (raw) => {
		expect(getAddress(raw)).toBeNull();
	});

	it("shortens a link to a part of this page", () => {
		expect(getAddress("page#part")).toBe("#part");
		expect(getAddress("https://example.com/docs/page#part")).toBe("#part");
	});

	it("follows a base that makes a fragment lead to another page", () => {
		const base = new URL("https://example.com/");

		expect(getAddress("#part", base)).toBe("../index.html#part");
		expect(getAddress("", base)).toBe("../index.html");
	});
});

describe("getFileBase", () => {
	it("leaves out the user name and password", () => {
		const context = { ...CONTEXT, url: "https://user:secret@example.com/docs/page?x#y" };

		expect(getFileBase(context).href).toBe("https://example.com/docs/page?x");
		expect(getAddress("/none", getFileBase(context))).toBe("https://example.com/none");
	});
});

describe("getFullAddress", () => {
	it("gives the address on the site, also for a saved file", () => {
		expect(getFullAddress("/", BASE)).toBe("https://example.com/");
	});

	it("gives nothing when the address is a full one or can't be read", () => {
		expect(getFullAddress("https://example.com", BASE)).toBeNull();
		expect(getFullAddress("mailto:x", BASE)).toBeNull();
	});
});

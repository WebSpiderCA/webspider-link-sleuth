import { describe, expect, it } from "vitest";

import { findSrcsetLinks } from "./srcset";

/** Get only the addresses of a srcset. */
function getUrls(srcset: string): string[] {
	return findSrcsetLinks(srcset).map((link) => link.url);
}

describe("findSrcsetLinks", () => {
	it("finds each address, with and without a size", () => {
		expect(getUrls("a.png 1x, b.png 2x")).toEqual(["a.png", "b.png"]);
		expect(getUrls("a.png, b.png 100w")).toEqual(["a.png", "b.png"]);
		expect(getUrls("\n\ta.png\n\t480w,\n\tb.png\n\t800w\n")).toEqual(["a.png", "b.png"]);
	});

	it("keeps commas inside an address", () => {
		expect(getUrls("/w_100,h_50/a.png 1x, /w_200,h_100/a.png 2x")).toEqual(["/w_100,h_50/a.png", "/w_200,h_100/a.png"]);
		// Without white space after the comma, it is one address to a browser too.
		expect(getUrls("a.png,b.png")).toEqual(["a.png,b.png"]);
	});

	it("keeps data: addresses whole, and what comes after them", () => {
		expect(getUrls("data:image/png;base64,iVBORw0= 1x, b.png 2x")).toEqual(["data:image/png;base64,iVBORw0=", "b.png"]);
	});

	it("doesn't split at a comma in brackets after an address", () => {
		expect(getUrls("a.png size(1, 2), b.png 2x")).toEqual(["a.png", "b.png"]);
		expect(getUrls("a.png (never closed, b.png")).toEqual(["a.png"]);
	});

	it("skips empty places", () => {
		expect(getUrls(",, a.png 1x,, ,b.png,,")).toEqual(["a.png", "b.png"]);
		expect(getUrls(" , ")).toEqual([]);
		expect(getUrls("")).toEqual([]);
	});

	it("finds an address whose size is wrong", () => {
		expect(getUrls("a.png 1x 2x, b.png big")).toEqual(["a.png", "b.png"]);
	});

	it("says where each address is", () => {
		const srcset = " a.png 1x, /b,c.png,, d.png,";
		const links = findSrcsetLinks(srcset);

		expect(links.map((link) => srcset.slice(link.start, link.end))).toEqual(["a.png", "/b,c.png", "d.png"]);
	});

	it("reads long runs of commas and brackets quickly", () => {
		const length = 200_000;

		expect(getUrls(`a${",".repeat(length)}b`)).toHaveLength(1);
		expect(getUrls(`a ${"(".repeat(length)}`)).toEqual(["a"]);
	});
});

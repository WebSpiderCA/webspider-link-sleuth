import { describe, expect, it } from "vitest";

import { compileUrlFilter } from "./urlFilter";

/** More than the slowest computer needs for a linear match, and far less than a match that tries every "*". */
const MAX_MATCH_MS = 2_000;

/** Check whether one exclude pattern catches an address. */
function isExcluded(pattern: string, address: string): boolean {
	return !compileUrlFilter([], [pattern])(new URL(address));
}

describe("compileUrlFilter", () => {
	it("lets everything through without patterns", () => {
		expect(compileUrlFilter([], [])(new URL("https://example.com/a"))).toBe(true);
	});

	it("needs one include pattern and no exclude pattern to match", () => {
		const isAllowed = compileUrlFilter(["/docs/", "/blog/"], ["draft"]);
		expect(isAllowed(new URL("https://example.com/docs/a"))).toBe(true);
		expect(isAllowed(new URL("https://example.com/blog/a"))).toBe(true);
		expect(isAllowed(new URL("https://example.com/shop/a"))).toBe(false);
		expect(isAllowed(new URL("https://example.com/blog/draft-1"))).toBe(false);
	});

	it("matches wildcards against the whole address, or the whole path and query", () => {
		expect(isExcluded("*.pdf", "https://example.com/a.PDF")).toBe(true);
		expect(isExcluded("*.pdf", "https://example.com/a.pdf?x=1")).toBe(false);
		expect(isExcluded("*://example.com/private/*", "https://example.com/private/a")).toBe(true);
		expect(isExcluded("/assets/*", "https://example.com/assets/a.js?v=2")).toBe(true);
		expect(isExcluded("/assets/*", "https://example.com/x/assets/a.js")).toBe(false);
		expect(isExcluded("/page?", "https://example.com/page1")).toBe(true);
		expect(isExcluded("/page?", "https://example.com/page")).toBe(false);
		expect(isExcluded("/*a*b", "https://example.com/xaxbxab")).toBe(true);
		expect(isExcluded("/*a*b", "https://example.com/xaxbxa")).toBe(false);
	});

	it("takes other special characters as they are", () => {
		expect(isExcluded("a.b+(c)", "https://example.com/a.b+(c)")).toBe(true);
		expect(isExcluded("a.b", "https://example.com/axb")).toBe(false);
	});

	it("ignores the fragment, and never sees a user name or password", () => {
		expect(isExcluded("*://example.com/*.pdf", "https://example.com/a.pdf#page=2")).toBe(true);
		expect(isExcluded("hunter2", "https://user:hunter2@example.com/a")).toBe(false);
	});

	it("takes the text after re: as a regular expression that sees upper and lower case", () => {
		expect(isExcluded("re:\\.(zip|exe)$", "https://example.com/a.zip")).toBe(true);
		expect(isExcluded("re:\\.(zip|exe)$", "https://example.com/a.ZIP")).toBe(false);
		expect(isExcluded("re:^/a", "https://example.com/abc")).toBe(true);
	});

	it("names a pattern that isn't a valid regular expression", () => {
		expect(() => compileUrlFilter(["re:("], [])).toThrow(
			'The filter pattern "re:(" isn\'t valid. Fix the part after "re:": Unterminated group.',
		);
	});

	it("refuses an empty pattern, which would match every address", () => {
		for (const pattern of ["", "  ", "re:"]) expect(() => compileUrlFilter([], [pattern])).toThrow(/empty/);
	});

	it("isn't slow for a long address and many wildcards", () => {
		const startedAt = performance.now();
		expect(isExcluded(`${"*a".repeat(50)}*b`, `https://example.com/${"a".repeat(20_000)}`)).toBe(false);
		expect(performance.now() - startedAt).toBeLessThan(MAX_MATCH_MS);
	});
});

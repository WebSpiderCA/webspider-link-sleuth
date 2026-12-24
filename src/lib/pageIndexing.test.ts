import { describe, expect, it } from "vitest";

import { isNoindex } from "./pageIndexing";

describe("isNoindex", () => {
	it.each([
		"noindex",
		"NOINDEX, nofollow",
		"nofollow,noindex",
		"none",
		"noindex nofollow",
		"max-snippet: 5, noindex",
		"unavailable_after: 25 Jun 2030 15:00:00 PST, noindex",
		"unavailable_after: Mon, 21 Oct 2030 07:28:00 GMT, noindex",
		"unavailable_after: Monday, 21-Oct-30 07:28:00 GMT\nnoindex",
		"max-snippet : 5, noindex",
		"nofollow\nnoindex",
	])("finds it in %j", (rules) => {
		expect(isNoindex(rules)).toBe(true);
	});

	it.each([
		"",
		"index, follow",
		"nofollow",
		"max-image-preview:none",
		"googlebot: noindex",
		"googlebot: nofollow, noindex",
		" googlebot : noindex",
		"googlebot: unavailable_after: Mon, 21 Oct 2030 07:28:00 GMT, noindex",
		"unavailable_after: Mon, 21 Oct 2030 07:28:00 GMT",
		"noindexing",
	])("doesn't find it in %j", (rules) => {
		expect(isNoindex(rules)).toBe(false);
	});
});

import type { FoundPlace } from "./linkRecords";

import { describe, expect, it } from "vitest";

import { LinkRecords } from "./linkRecords";

const KEY = "https://site.test/a";

/** Make a place where a page was found. */
function makePlace(depth = 1, from = "https://site.test/", text = "A", tag = "a"): FoundPlace {
	return { kind: "page", depth, isLink: true, referrer: { from, text, tag } };
}

describe("LinkRecords", () => {
	it("starts each address as not checked, so that a stopped crawl never calls it broken", () => {
		const records = new LinkRecords(10);
		records.add(KEY, makePlace());

		expect(records.getFindings().urls).toMatchObject([{ url: KEY, status: "unchecked", kind: "page", depth: 1 }]);
	});

	it("keeps one record for an address, with the fewest clicks and every place", () => {
		const records = new LinkRecords(10);
		records.add(KEY, { ...makePlace(3, "https://site.test/x"), kind: "asset", isLink: false });
		const entry = records.add(KEY, makePlace(2, "https://site.test/y"));
		records.add(KEY, makePlace(4, "https://site.test/y"));

		expect(entry).toMatchObject({ linkDepth: 2, record: { depth: 2, kind: "page", referrerCount: 2 } });
		expect(records.getCount()).toBe(1);
	});

	it("keeps the first 25 places, and counts all", () => {
		const records = new LinkRecords(10);
		for (let i = 0; i < 40; i++) records.add(KEY, makePlace(1, `https://site.test/${i}`));
		const [record] = records.getFindings().urls;

		expect(record.referrers).toHaveLength(25);
		expect(record.referrerCount).toBe(40);
	});

	it("leaves out addresses over the limit, but no start address and no further place", () => {
		const records = new LinkRecords(1);
		records.add(KEY, { ...makePlace(0), referrer: null });
		records.add("https://site.test/b", { ...makePlace(0), referrer: null });

		expect(records.hasLeftOut()).toBe(false);
		expect(records.add(KEY, makePlace())).not.toBeNull();
		expect(records.hasLeftOut()).toBe(false);
		expect(records.add("https://site.test/c", makePlace())).toBeNull();
		expect(records.getFindings()).toMatchObject({ truncated: true, urls: [{ url: KEY }, {}] });
	});

	it("counts what it can't keep a record of", () => {
		const records = new LinkRecords(1);
		for (let i = 0; i < 150; i++) records.addInvalid({ raw: `http://${i} /`, from: KEY, text: "" });
		for (const scheme of ["tel:", "data:", "tel:"]) records.addIgnored(scheme);
		const { invalidLinks, invalidLinkCount, ignoredSchemes } = records.getFindings();

		expect(invalidLinks).toHaveLength(100);
		expect(invalidLinkCount).toBe(150);
		expect(ignoredSchemes).toEqual({ "tel:": 2, "data:": 1 });
	});
});

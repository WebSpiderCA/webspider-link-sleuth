import { describe, expect, it } from "vitest";

import { makeFindings, makeFullFindings, makeReferrers, makeUrl, SITE } from "../../test/fixtures/sampleFindings";
import { buildCheckReport } from "./checkReport";
import { buildReportData } from "./reportData";

describe("buildReportData", () => {
	it("puts each address in its lists", () => {
		const data = buildReportData(buildCheckReport(makeFullFindings()));
		const counts = Object.entries(data.lists).map(([id, rows]) => [id, rows.length]);
		expect(Object.fromEntries(counts)).toEqual({
			broken: 3,
			blocked: 1,
			unread: 2,
			skipped: 3,
			redirects: 1,
			mailto: 2,
			all: 17,
		});
		expect(data.pages).toHaveLength(7);
	});

	it("keeps each address once", () => {
		const { addresses } = buildReportData(buildCheckReport(makeFullFindings()));
		expect(new Set(addresses).size).toBe(addresses.length);
	});

	it("allows links to web and mail addresses only", () => {
		const urls = [`${SITE}/`, "mailto:a@b.test", "javascript:alert(1)", "data:text/html,x", "file:///c:/x", "x"];
		const data = buildReportData(buildCheckReport(makeFindings({ urls: urls.map((url) => makeUrl(url)) })));
		const links = data.addresses.filter((_address, i) => !(i in data.hrefs));
		expect(links.sort()).toEqual([`${SITE}/`, "mailto:a@b.test"]);
		expect(Object.values(data.hrefs)).toEqual([null, null, null, null]);
	});

	it("keeps the first places only, and how many there were", () => {
		const url = makeUrl(`${SITE}/`, { referrers: makeReferrers(25), referrerCount: 900 });
		const [row] = buildReportData(buildCheckReport(makeFindings({ urls: [url] }))).rows;
		expect(row.places).toHaveLength(10);
		expect(row.placeCount).toBe(900);
	});

	it("leaves out what is empty", () => {
		const [row] = buildReportData(buildCheckReport(makeFindings({ urls: [makeUrl(`${SITE}/`)] }))).rows;
		expect(JSON.parse(JSON.stringify(row))).toEqual({
			address: 0,
			status: "ok",
			kind: "page",
			code: 200,
			type: "text/html",
			depth: 1,
			crawl: "done",
			placeCount: 0,
		});
	});
});

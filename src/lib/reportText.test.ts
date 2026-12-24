import { describe, expect, it } from "vitest";

import {
	HOSTILE_TEXTS,
	makeFindings,
	makeFullFindings,
	makeReferrers,
	makeUrl,
	SITE,
} from "../../test/fixtures/sampleFindings";
import { buildCheckReport } from "./checkReport";
import { renderBrokenList, renderUrlsCsv } from "./reportText";

/**
 * Read a CSV file as a spreadsheet does.
 * @param csv The file
 * @return The fields of each line
 */
function parseCsv(csv: string): string[][] {
	const fields = [...csv.matchAll(/("(?:[^"]|"")*"|[^,\r\n]*)(,|\r\n)/g)];
	const rows: string[][] = [[]];
	for (const [, field, end] of fields) {
		rows[rows.length - 1].push(field.startsWith('"') ? field.slice(1, -1).replaceAll('""', '"') : field);
		if (end !== ",") rows.push([]);
	}
	return rows.slice(0, -1);
}

describe("renderUrlsCsv", () => {
	it("starts with a byte order mark, and the columns in their usual order", () => {
		const [header] = renderUrlsCsv(buildCheckReport(makeFindings()));
		expect(header).toBe(
			"\ufeffurl,status,httpStatus,kind,contentType,title,depth,referrers,error,reason,crawl,finalUrl,referrerCount\r\n",
		);
	});

	it("writes one line for each address", () => {
		const report = buildCheckReport(makeFullFindings());
		const rows = parseCsv([...renderUrlsCsv(report)].join("")).slice(1);
		expect(rows.map(([url]) => url)).toEqual(report.urls.map(({ url }) => url));
		const byUrl = new Map(rows.map((row) => [row[0], row]));
		expect(byUrl.get(`${SITE}/old`)?.[11]).toBe(`${SITE}/list?p=1`);
		expect(byUrl.get(`${SITE}/unread`)?.slice(8, 11)).toEqual(["The page stopped answering", "", "failed"]);
		expect(byUrl.get("https://busy.test/")?.slice(8, 10)).toEqual(["HTTP 503", "robots-unreachable"]);
		expect(byUrl.get(`${SITE}/gone`)?.[7].split(" | ")).toHaveLength(10);
		expect(byUrl.get(`${SITE}/gone`)?.[12]).toBe("1300");
	});

	it("keeps hostile texts in their own field, and none starts a formula", () => {
		for (const text of [...HOSTILE_TEXTS, "=1+1", "+1", "@SUM(A1)", "a;=1+1", 'a","b']) {
			const referrers = [{ from: `${SITE}/`, text, tag: "a" }];
			const report = buildCheckReport(makeFindings({ urls: [makeUrl(`${SITE}/`, { title: text, referrers })] }));
			const rows = parseCsv([...renderUrlsCsv(report)].join(""));
			expect(rows).toHaveLength(2);
			expect(rows[1]).toHaveLength(13);
			for (const field of rows[1]) expect(field).not.toMatch(/(^|[;\t\r\n])[ "]*[=+@-]/);
		}
	});

	it("keeps every cell within what Excel can hold", () => {
		const url = `${SITE}/?q=${"x".repeat(100_000)}`;
		const row = parseCsv([...renderUrlsCsv(buildCheckReport(makeFindings({ urls: [makeUrl(url)] })))].join(""))[1];
		expect(Math.max(...row.map((field) => field.length))).toBeLessThan(32_767);
	});
});

describe("renderBrokenList", () => {
	it("lists broken links, anchors and invalid addresses", () => {
		const lines = [...renderBrokenList(buildCheckReport(makeFullFindings()))];
		expect(lines).toEqual([
			`https://down.test/\t\tnet::ERR_CONNECTION_REFUSED\t${SITE}/from-1\r\n`,
			`${SITE}/gone\t404\tHTTP 404\t${SITE}/from-1\r\n`,
			"mailto:nobody\t\tInvalid mail address\t\r\n",
			`${SITE}/list?p=1#100%25%20sure\t\tbroken anchor\t${SITE}/\r\n`,
			`http://bad host/\t\tinvalid address\t${SITE}/\r\n`,
		]);
	});

	it("is empty when nothing is broken", () => {
		expect([...renderBrokenList(buildCheckReport(makeFindings()))]).toEqual([]);
	});

	it("keeps tabs and line ends from a page out of the columns", () => {
		const urls = [makeUrl("mailto:a\tb\r\nc", { status: "broken", error: "x\ty", referrers: makeReferrers(1) })];
		const [line, ...others] = renderBrokenList(buildCheckReport(makeFindings({ urls })));
		expect(others).toEqual([]);
		expect(line.split("\t")).toEqual(["mailto:a b c", "200", "x y", `${SITE}/from-1\r\n`]);
	});
});

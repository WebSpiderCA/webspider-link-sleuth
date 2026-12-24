import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeFindings, makeFullFindings, makeUrl, SITE } from "../../test/fixtures/sampleFindings";
import { buildCheckReport } from "./checkReport";
import { checkReportFolder, writeCheckReport } from "./reportWriter";

const FILE_NAMES = ["broken.txt", "report.html", "report.json", "sitemap.xml", "urls.csv"];

let dir: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "webspider-report-"));
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

describe("writeCheckReport", () => {
	it("writes every file into a new folder and says where", async () => {
		const outputDir = join(dir, "a", "b");
		const report = buildCheckReport(makeFullFindings());
		const files = await writeCheckReport(outputDir, report);
		expect((await readdir(outputDir)).sort()).toEqual(FILE_NAMES);
		expect(files).toEqual({
			html: join(outputDir, "report.html"),
			json: join(outputDir, "report.json"),
			csv: join(outputDir, "urls.csv"),
			broken: join(outputDir, "broken.txt"),
			sitemap: join(outputDir, "sitemap.xml"),
			moreSitemaps: [],
		});
		expect(JSON.parse(await readFile(files.json, "utf8"))).toEqual(report);
	});

	it("writes the same files for the same findings", async () => {
		for (const name of ["a", "b"]) await writeCheckReport(join(dir, name), buildCheckReport(makeFullFindings()));
		for (const name of FILE_NAMES) {
			expect(await readFile(join(dir, "a", name))).toEqual(await readFile(join(dir, "b", name)));
		}
	});

	it("names the other sites' sitemaps", async () => {
		const urls = [makeUrl(`${SITE}/`), makeUrl("https://docs.site.test/")];
		const files = await writeCheckReport(dir, buildCheckReport(makeFindings({ urls })));
		expect(files.moreSitemaps).toEqual([join(dir, "sitemap-docs.site.test.xml")]);
	});

	it("saves the other files when one can't be written", async () => {
		await mkdir(join(dir, "urls.csv", "inside"), { recursive: true });
		await expect(writeCheckReport(dir, buildCheckReport(makeFindings()))).rejects.toThrow("urls.csv");
		expect((await readdir(dir)).sort()).toEqual(FILE_NAMES);
	});

	it("survives a page with thousands of folders in its address", async () => {
		const url = `${SITE}/${"x/".repeat(20_000)}`;
		await writeCheckReport(dir, buildCheckReport(makeFindings({ urls: [makeUrl(url)] })));
		expect(await readFile(join(dir, "report.html"), "utf8")).toContain(url);
	});
});

describe("checkReportFolder", () => {
	it("makes the folder and leaves it empty", async () => {
		await checkReportFolder(join(dir, "new"));
		expect(await readdir(join(dir, "new"))).toEqual([]);
	});

	it("names a file that can't be written", async () => {
		await mkdir(join(dir, "report.html"));
		await expect(checkReportFolder(dir)).rejects.toThrow("report.html");
	});

	it("names a folder that can't be made", async () => {
		await writeFile(join(dir, "file"), "");
		await expect(checkReportFolder(join(dir, "file", "report"))).rejects.toThrow(/Can't make the folder .*report/);
	});
});

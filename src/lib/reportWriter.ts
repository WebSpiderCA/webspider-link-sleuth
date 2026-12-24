import type { CheckReport, CheckReportFiles } from "../types/report";

import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { getErrorMessage } from "./errors";
import { renderHtmlReport } from "./reportHtml";
import { renderJson } from "./reportJson";
import { renderBrokenList, renderUrlsCsv } from "./reportText";
import { checkFileWritable, writeFiles } from "./safeFile";
import { renderSitemaps } from "./sitemap";

/** The names of a report's files, except a sitemap's extra ones. */
export const REPORT_FILE_NAMES = {
	html: "report.html",
	json: "report.json",
	csv: "urls.csv",
	broken: "broken.txt",
	sitemap: "sitemap.xml",
};

/**
 * Make the folder for a report, and check that its files can be written. Call it before the check: a problem found after
 * hours of crawling costs those hours.
 * @param outputDir The folder
 * @return A promise that resolves when all is well, and rejects with an error that names the file or folder
 */
export async function checkReportFolder(outputDir: string): Promise<void> {
	await makeFolder(outputDir);
	for (const name of Object.values(REPORT_FILE_NAMES)) await checkFileWritable(join(outputDir, name));
}

/**
 * Write a report's files. No file is ever left half written.
 * @param outputDir The folder, made when it isn't there
 * @param report The report
 * @return A promise of the files' paths. It rejects when a file couldn't be written, after writing the others
 */
export async function writeCheckReport(outputDir: string, report: CheckReport): Promise<CheckReportFiles> {
	await makeFolder(outputDir);
	const getPath = (name: string): string => join(outputDir, name);
	const [sitemap, ...moreSitemaps] = renderSitemaps(report.sitemap, report.startUrls, report.summary.isPartial).map(
		({ name, content }) => ({ path: getPath(name), content }),
	);
	await writeFiles([
		// The JSON has everything the others have, so it goes first in case the disk fills up.
		{ path: getPath(REPORT_FILE_NAMES.json), content: renderJson(report) },
		{ path: getPath(REPORT_FILE_NAMES.html), content: renderHtmlReport(report) },
		{ path: getPath(REPORT_FILE_NAMES.csv), content: renderUrlsCsv(report) },
		{ path: getPath(REPORT_FILE_NAMES.broken), content: renderBrokenList(report) },
		sitemap,
		...moreSitemaps,
	]);
	return {
		html: getPath(REPORT_FILE_NAMES.html),
		json: getPath(REPORT_FILE_NAMES.json),
		csv: getPath(REPORT_FILE_NAMES.csv),
		broken: getPath(REPORT_FILE_NAMES.broken),
		sitemap: sitemap.path,
		moreSitemaps: moreSitemaps.map(({ path }) => path),
	};
}

/**
 * Make a folder and those above it.
 * @param dir The folder
 * @return A promise that resolves when it is there, and rejects with an error that names it
 */
async function makeFolder(dir: string): Promise<void> {
	try {
		await mkdir(dir, { recursive: true });
	} catch (err) {
		throw new Error(`Can't make the folder '${dir}' for the report: ${getErrorMessage(err)}`, { cause: err });
	}
}

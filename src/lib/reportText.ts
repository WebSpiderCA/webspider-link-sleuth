import type { CheckReport, Referrer, UrlRecord } from "../types/report";

import { describeUrl, getAnchorAddress } from "./checkReport";
import { escapeCsvField } from "./escape";
import { shortenText, toSingleLine } from "./format";

/** Line ends for Windows programs, and what RFC 4180 asks of CSV. */
const LINE_END = "\r\n";
/** Tells Excel that the file is UTF-8. Without it, accents turn into other characters there. */
const BYTE_ORDER_MARK = "\ufeff";
/** The longest text in a cell. Excel holds 32,767 characters and moves the rest elsewhere; escaping can add some. */
const MAX_CELL_LENGTH = 32_000;
/** The places shown for one address. The `referrerCount` column has the real number. */
const MAX_CSV_REFERRERS = 10;

/** The columns of `urls.csv`. New ones go at the end, so that existing spreadsheets keep working. */
const CSV_COLUMNS: readonly [name: string, getValue: (record: UrlRecord) => string | number | null][] = [
	["url", (record) => record.url],
	["status", (record) => record.status],
	["httpStatus", (record) => record.httpStatus],
	["kind", (record) => record.kind],
	["contentType", (record) => record.contentType],
	["title", (record) => record.title],
	["depth", (record) => record.depth],
	["referrers", (record) => record.referrers.slice(0, MAX_CSV_REFERRERS).map(formatReferrer).join(" | ")],
	["error", (record) => record.error ?? record.crawlError],
	["reason", (record) => record.reason],
	["crawl", (record) => record.crawl],
	["finalUrl", (record) => record.finalUrl],
	["referrerCount", (record) => record.referrerCount],
];

/** What `broken.txt` says about links that have no record of their own. */
const BROKEN_ANCHOR = "broken anchor";
const INVALID_ADDRESS = "invalid address";

/**
 * Write every address as a CSV table for a spreadsheet.
 * @param report The report
 * @return The file, one line at a time
 */
export function* renderUrlsCsv(report: CheckReport): Generator<string> {
	yield BYTE_ORDER_MARK + CSV_COLUMNS.map(([name]) => name).join(",") + LINE_END;
	for (const record of report.urls) {
		yield CSV_COLUMNS.map(([, getValue]) => formatCell(getValue(record))).join(",") + LINE_END;
	}
}

/**
 * Write what is broken as plain text: the address, HTTP status, problem and first place found, with tabs between.
 * @param report The report
 * @return The file, one line at a time. Nothing when nothing is broken
 */
export function* renderBrokenList(report: CheckReport): Generator<string> {
	for (const record of report.broken) {
		yield formatLine([record.url, record.httpStatus ?? "", describeUrl(record), record.referrers[0]?.from ?? ""]);
	}
	for (const anchor of report.brokenAnchors) {
		yield formatLine([getAnchorAddress(anchor), "", BROKEN_ANCHOR, anchor.from]);
	}
	for (const link of report.invalidLinks) yield formatLine([link.raw, "", INVALID_ADDRESS, link.from]);
}

/**
 * Write a place where an address was found.
 * @param referrer The place
 * @return Its address, and the link's text when it has one
 */
function formatReferrer(referrer: Referrer): string {
	return referrer.text ? `${referrer.from} (${referrer.text})` : referrer.from;
}

/**
 * Write one CSV field that fits in a cell.
 * @param value The field
 * @return The field, escaped
 */
function formatCell(value: string | number | null): string {
	return escapeCsvField(typeof value === "string" ? shortenText(value, MAX_CELL_LENGTH) : value);
}

/**
 * Write one line of fields with tabs between.
 * @param fields The fields
 * @return The line
 */
function formatLine(fields: readonly (string | number)[]): string {
	return fields.map((field) => toSingleLine(String(field))).join("\t") + LINE_END;
}

import type {
	BrokenAnchor,
	CheckedUrl,
	CheckFindings,
	CheckReport,
	CheckReportOptions,
	CheckSummary,
	Referrer,
	SkipReason,
	UrlRecord,
	UrlStatus,
} from "../types/report";

import { VERSION } from "./appInfo";
import { formatQuantity, shortenText, toSingleLine } from "./format";
import { redactText, redactValue } from "./redact";
import { isSitemapUrl } from "./sitemap";
import { isRecord } from "./typeGuards";
import { getSafeHref } from "./url";

/** The report's order: what needs attention first. */
const STATUS_ORDER: Readonly<Record<UrlStatus, number>> = {
	broken: 0,
	blocked: 1,
	unchecked: 2,
	redirect: 3,
	skipped: 4,
	ok: 5,
};

/** Why an address was skipped, for people to read. */
const SKIP_REASON_TEXTS: Readonly<Record<SkipReason, string>> = {
	"robots.txt": "robots.txt doesn't allow it",
	"robots-unreachable": "robots.txt couldn't be read",
	excluded: "Left out by --include or --exclude",
	external: "On another site (--no-external)",
};

/** The longest texts kept from a page. A crawled page can have a title of any length. */
const MAX_TITLE_LENGTH = 300;
const MAX_TEXT_LENGTH = 200;
const MAX_TYPE_LENGTH = 100;

/** The parts of a report that a reader can't do without. */
const REPORT_LISTS = [
	"startUrls",
	"urls",
	"broken",
	"blocked",
	"redirects",
	"mailto",
	"brokenAnchors",
	"invalidLinks",
	"sitemap",
];
const REPORT_COUNTS = ["total", "ok", "broken", "blocked", "redirect", "skipped", "unchecked", "pagesUnread"];

/**
 * Make what a check found into its report: clean the texts, sort, count, and pick the lists.
 * @param findings What the check found
 * @return The report. It shares nothing with the findings that could change later
 */
export function buildCheckReport(findings: CheckFindings): CheckReport {
	const brokenAnchors = findings.brokenAnchors.map((anchor) => ({
		from: cleanAddress(anchor.from),
		to: cleanAddress(anchor.to),
		fragment: anchor.fragment,
		text: cleanText(anchor.text),
	}));
	brokenAnchors.sort(
		(a, b) => compareText(a.from, b.from) || compareText(a.to, b.to) || compareText(a.fragment, b.fragment),
	);
	const anchorCounts = new Map<string, number>();
	for (const { to } of brokenAnchors) anchorCounts.set(to, (anchorCounts.get(to) ?? 0) + 1);

	const urls = findings.urls.map((found) => cleanRecord(found, anchorCounts)).sort(compareRecords);
	return {
		tool: "webspider",
		version: VERSION,
		mode: "check",
		startUrls: findings.startUrls.map(cleanAddress),
		startedAt: findings.startedAt,
		finishedAt: findings.finishedAt,
		durationMs: findings.durationMs,
		truncated: findings.truncated,
		stopReason: findings.stopReason,
		stopError: cleanError(findings.stopError),
		options: redactValue(findings.options) as CheckReportOptions,
		summary: getSummary(findings, urls),
		broken: urls.filter((record) => record.status === "broken"),
		blocked: urls.filter((record) => record.status === "blocked"),
		redirects: urls.filter((record) => record.status === "redirect"),
		brokenAnchors,
		invalidLinks: findings.invalidLinks
			.map((link) => ({
				// Redacted before it is cut: half a password in an address no longer looks like one.
				raw: cleanText(redactText(toSingleLine(link.raw))),
				from: cleanAddress(link.from),
				text: cleanText(link.text),
			}))
			.sort((a, b) => compareText(a.from, b.from) || compareText(a.raw, b.raw)),
		ignoredSchemes: sortCounts(findings.ignoredSchemes),
		mailto: urls.filter((record) => record.kind === "mailto"),
		sitemap: urls
			.filter(isSitemapUrl)
			.map(({ url, title, depth }) => ({ url, title, depth }))
			.sort((a, b) => compareText(a.url, b.url)),
		urls,
	};
}

/**
 * Say what a report is missing, for people to read.
 * @param report The report
 * @return One sentence for each reason, or none when the check covered everything
 */
export function getPartialReasons(report: CheckReport): string[] {
	const { summary, options, stopError } = report;
	const reasons: string[] = [];
	if (summary.stopReason === "cancelled") reasons.push("The check was cancelled before it was done.");
	if (summary.stopReason === "failed") {
		reasons.push(`The check stopped early because something went wrong: ${stopError ?? "unknown error"}`);
	}
	if (summary.unchecked) reasons.push(`Addresses found but not checked: ${summary.unchecked}.`);
	if (summary.pagesUnread) reasons.push(`Pages whose links couldn't all be read: ${summary.pagesUnread}.`);
	const unopenedCount = countUnopenedPages(report.urls);
	if (unopenedCount) {
		reasons.push(
			`Pages not opened, because the site blocked the checker or its robots.txt couldn't be read: ${unopenedCount}.`,
		);
	}
	if (summary.truncated) {
		const limit = formatQuantity(options.maxUrls, "address", "addresses");
		reasons.push(`The check reached its limit of ${limit} (--max-urls), so others were left out.`);
	}
	return reasons;
}

/**
 * Say what is wrong with an address, or why it was skipped, for people to read.
 * @param record The address's record
 * @return The text, or "" when there is nothing to say
 */
export function describeUrl(record: UrlRecord): string {
	if (record.status === "unchecked") return record.error || "The check stopped before its turn";
	const reason = record.reason ? SKIP_REASON_TEXTS[record.reason] : "";
	if (reason) return record.error ? `${reason}: ${record.error}` : reason;
	if (record.error) return record.error;
	if (record.status !== "broken" && record.status !== "blocked") return "";
	return record.httpStatus === null ? "No answer" : `HTTP ${record.httpStatus}`;
}

/**
 * Get the whole address a broken anchor's link leads to.
 * @param anchor The broken anchor
 * @return The page's address with the fragment, encoded so that it decodes to the same name
 */
export function getAnchorAddress(anchor: BrokenAnchor): string {
	const url = URL.canParse(anchor.to) ? new URL(anchor.to) : null;
	if (!url) return `${anchor.to}#${anchor.fragment}`;
	// The URL parser encodes everything a fragment can't hold, but takes a "%" for the start of an escape.
	url.hash = anchor.fragment.replaceAll("%", "%25");
	return url.href;
}

/**
 * Check whether data of unknown origin, such as a file, is a report this version can read.
 * @param value The parsed JSON
 * @return True when its lists and counts are there. The records in the lists aren't looked at
 */
export function isCheckReport(value: unknown): value is CheckReport {
	if (!isRecord(value) || value.tool !== "webspider" || value.mode !== "check") return false;
	const summary = value.summary;
	return (
		isRecord(value.options) &&
		isRecord(summary) &&
		REPORT_LISTS.every((name) => Array.isArray(value[name])) &&
		REPORT_COUNTS.every((name) => typeof summary[name] === "number")
	);
}

/**
 * Count what is in the records.
 * @param findings What the check found
 * @param urls The report's records
 * @return The numbers
 */
function getSummary(findings: CheckFindings, urls: readonly UrlRecord[]): CheckSummary {
	const count = (isCounted: (record: UrlRecord) => boolean): number => urls.filter(isCounted).length;
	const isChecked = (record: UrlRecord): boolean => record.status !== "skipped" && record.status !== "unchecked";
	const unchecked = count((record) => record.status === "unchecked");
	const pagesUnread = count((record) => record.crawl === "failed" || record.crawl === "partial");
	return {
		total: urls.length,
		ok: count((record) => record.status === "ok"),
		broken: count((record) => record.status === "broken"),
		blocked: count((record) => record.status === "blocked"),
		redirect: count((record) => record.status === "redirect"),
		skipped: count((record) => record.status === "skipped"),
		unchecked,
		mailto: count((record) => record.kind === "mailto"),
		pagesCrawled: count((record) => record.crawl === "done" || record.crawl === "partial"),
		pagesUnread,
		pagesPastDepth: count((record) => record.crawl === "past-depth"),
		assetsChecked: count((record) => record.kind === "asset" && isChecked(record)),
		externalChecked: count((record) => record.kind === "external" && isChecked(record)),
		brokenAnchors: findings.brokenAnchors.length,
		invalidLinks: findings.invalidLinkCount,
		ignoredSchemes: sortCounts(findings.ignoredSchemes),
		truncated: findings.truncated,
		stopReason: findings.stopReason,
		isPartial:
			findings.truncated ||
			findings.stopReason !== null ||
			unchecked > 0 ||
			pagesUnread > 0 ||
			countUnopenedPages(urls) > 0,
	};
}

/**
 * Count the site's pages that the check should have read but wasn't let in to. What they link to is missing from the
 * report. Broken pages don't count: they are the site's own fault, and listed as such.
 * @param urls The report's records
 * @return The number of pages
 */
function countUnopenedPages(urls: readonly UrlRecord[]): number {
	return urls.filter(
		({ kind, status, reason }) => kind === "page" && (status === "blocked" || reason === "robots-unreachable"),
	).length;
}

/**
 * Copy one address's record, safe to show in any format.
 * @param found The record as the check made it
 * @param anchorCounts The number of broken anchors by page address
 * @return The copy, its fields always in the same order
 */
function cleanRecord(found: CheckedUrl, anchorCounts: ReadonlyMap<string, number>): UrlRecord {
	const url = cleanAddress(found.url);
	const record: UrlRecord = {
		url,
		status: found.status,
		kind: found.kind,
		httpStatus: found.httpStatus,
		contentType: shortenText(toSingleLine(found.contentType), MAX_TYPE_LENGTH),
		title: shortenText(toSingleLine(found.title), MAX_TITLE_LENGTH),
		depth: found.depth,
		finalUrl: found.finalUrl === null ? null : cleanAddress(found.finalUrl),
		redirects: found.redirects.map((step) => ({ url: cleanAddress(step.url), status: step.status })),
		error: cleanError(found.error),
		reason: found.reason,
		method: found.method,
		durationMs: found.durationMs,
		size: found.size,
		crawl: found.crawl,
		crawlError: cleanError(found.crawlError),
		noindex: found.noindex,
		canonicalUrl: found.canonicalUrl === null ? null : cleanAddress(found.canonicalUrl),
		referrers: found.referrers.map(cleanReferrer),
		referrerCount: Math.max(found.referrerCount, found.referrers.length),
		brokenAnchors: anchorCounts.get(url) ?? 0,
	};
	return found.mx ? { ...record, mx: found.mx.map(cleanText) } : record;
}

/**
 * Copy a place where an address was found, safe to show.
 * @param referrer The place
 * @return The copy
 */
function cleanReferrer(referrer: Referrer): Referrer {
	return { from: cleanAddress(referrer.from), text: cleanText(referrer.text), tag: referrer.tag };
}

/**
 * Remove the user name and password from an address. Only an "@" can end them, so the many addresses without one aren't
 * parsed again.
 * @param address The address
 * @return The address, otherwise unchanged unless it had to be parsed
 */
function cleanAddress(address: string): string {
	if (!address.includes("@") || address.startsWith("mailto:")) return address;
	return getSafeHref(address) ?? redactText(address);
}

/**
 * Put a text from a page on one line of limited length.
 * @param text The text
 * @return The clean text
 */
function cleanText(text: string): string {
	return shortenText(toSingleLine(text), MAX_TEXT_LENGTH);
}

/**
 * Put an error on one line without secrets.
 * @param error The error, or null
 * @return The clean error, or null when there is none
 */
function cleanError(error: string | null): string | null {
	return error ? redactText(toSingleLine(error)) : null;
}

/**
 * Order two records by status, then address.
 * @param a One record
 * @param b The other
 * @return Below 0 when `a` comes first
 */
function compareRecords(a: UrlRecord, b: UrlRecord): number {
	return STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || compareText(a.url, b.url);
}

/**
 * Copy counts in the order of their names, so that two checks of one site give the same report.
 * @param counts The counts by name
 * @return The copy
 */
function sortCounts(counts: Readonly<Record<string, number>>): Record<string, number> {
	return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => compareText(a, b)));
}

/**
 * Order two texts by their characters' codes. It gives the same order on every computer, whatever its language.
 * @param a One text
 * @param b The other
 * @return Below 0 when `a` comes first, 0 when they are equal
 */
function compareText(a: string, b: string): number {
	if (a === b) return 0;
	return a < b ? -1 : 1;
}

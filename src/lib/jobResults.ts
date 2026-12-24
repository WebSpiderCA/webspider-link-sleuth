import type { CheckResult, MirrorResult, PartialList, ResultUrl } from "../types/app";
import type { MirrorOutcome } from "../types/mirror";
import type { CheckReport, UrlRecord } from "../types/report";

import { describeUrl, getPartialReasons } from "./checkReport";

/** The most items of a list that the page gets. The report and `mirror.json` have them all. */
export const MAX_LIST_ITEMS = 100;
/** The most places shown for an address. */
const MAX_REFERRERS = 3;

/** Takes a job's own secrets out of a message. */
type HideSecrets = (text: string) => string;

/**
 * Get what the page shows of a report.
 * @param report The report
 * @param hideSecrets Goes over every message. Addresses stay as they are, as in the report
 * @return Its counts, and the start of its lists
 */
export function getCheckResult(report: CheckReport, hideSecrets: HideSecrets): CheckResult {
	const toResultUrl = (record: UrlRecord): ResultUrl => getResultUrl(record, hideSecrets(describeUrl(record)));
	const unread = report.urls.filter(({ crawl }) => crawl === "failed" || crawl === "partial");
	return {
		mode: "check",
		summary: report.summary,
		partialReasons: getPartialReasons(report).map(hideSecrets),
		durationMs: report.durationMs,
		broken: cutList(report.broken, toResultUrl),
		blocked: cutList(report.blocked, toResultUrl),
		unread: cutList(unread, (record) => getResultUrl(record, hideSecrets(record.crawlError ?? ""))),
		redirects: cutList(report.redirects, toResultUrl),
		brokenAnchors: cutList(report.brokenAnchors, (anchor) => ({ ...anchor })),
		// The report itself keeps only the first ones, but counts all.
		invalidLinks: { ...cutList(report.invalidLinks, (link) => ({ ...link })), total: report.summary.invalidLinks },
	};
}

/**
 * Get what the page shows of a mirror.
 * @param outcome What the mirror gave
 * @param hideSecrets Goes over every message
 * @return Its counts, and the start of its lists
 */
export function getMirrorResult({ manifest, isOldCopyKept }: MirrorOutcome, hideSecrets: HideSecrets): MirrorResult {
	const pages = manifest.entries.filter(({ kind }) => kind === "page");
	return {
		mode: "mirror",
		summary: manifest.summary,
		stopReason: manifest.stopReason,
		stopError: manifest.stopError === null ? null : hideSecrets(manifest.stopError),
		isOldCopyKept,
		durationMs: manifest.durationMs,
		pages: cutList(pages, ({ url, title, relPath, size }) => ({ url, title, relPath, size })),
		errors: cutList(manifest.errors, (error) => ({ ...error, error: hideSecrets(error.error) })),
		skipped: cutList(manifest.skipped, (skipped) => ({ ...skipped })),
		hasMoreSkipped: manifest.hasMoreSkipped,
	};
}

/**
 * Take the start of a list.
 * @param items The whole list
 * @param convert Makes an item into what the page gets
 * @return The first items, and how many there are
 */
function cutList<T, R>(items: readonly T[], convert: (item: T) => R): PartialList<R> {
	return { total: items.length, items: items.slice(0, MAX_LIST_ITEMS).map(convert) };
}

/** Get what the page shows of an address, with what is wrong with it. */
function getResultUrl(record: UrlRecord, problem: string): ResultUrl {
	const { url, status, kind, httpStatus, title, finalUrl, referrers, referrerCount } = record;
	return {
		url,
		status,
		kind,
		httpStatus,
		title,
		finalUrl,
		problem,
		referrers: referrers.slice(0, MAX_REFERRERS),
		referrerCount,
	};
}

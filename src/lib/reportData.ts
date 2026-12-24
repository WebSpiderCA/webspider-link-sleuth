import type { CheckReport, ReportData, ReportListId, ReportRow, UrlRecord } from "../types/report";

import { describeUrl, getAnchorAddress } from "./checkReport";
import { shortenText } from "./format";
import { getSafeHref } from "./url";

/** The places shown for one address. A menu link is on every page: all of them would make the file far too large. */
const MAX_PLACES = 10;
/** The longest link text shown. */
const MAX_PLACE_TEXT_LENGTH = 80;

/** Which addresses each list of the HTML report shows. */
const LIST_RULES: Readonly<Record<ReportListId, (record: UrlRecord) => boolean>> = {
	broken: (record) => record.status === "broken",
	blocked: (record) => record.status === "blocked",
	unread: (record) => record.crawl === "failed" || record.crawl === "partial",
	skipped: (record) => record.status === "skipped" || record.status === "unchecked",
	redirects: (record) => record.status === "redirect",
	mailto: (record) => record.kind === "mailto",
	all: () => true,
};

/** Keeps every address of the report once, and gives its number. */
class AddressBook {
	private addresses: string[];
	private hrefs: Record<number, string | null>;
	private indexes: Map<string, number>;

	/** Make an empty book. */
	public constructor() {
		this.addresses = [];
		this.hrefs = {};
		this.indexes = new Map();
	}

	/**
	 * Get an address's number, and add it when it is new.
	 * @param address The address
	 * @return Its index in `getAddresses`
	 */
	public getIndex(address: string): number {
		const known = this.indexes.get(address);
		if (known !== undefined) return known;
		const index = this.addresses.push(address) - 1;
		this.indexes.set(address, index);
		const href = getSafeHref(address);
		if (href !== address) this.hrefs[index] = href;
		return index;
	}

	/**
	 * Get every address.
	 * @return The addresses, in the order they were added
	 */
	public getAddresses(): string[] {
		return this.addresses;
	}

	/**
	 * Get what to link to, where that isn't the address itself.
	 * @return The links by index. Null for an address that mustn't be clickable
	 */
	public getHrefs(): Record<number, string | null> {
		return this.hrefs;
	}
}

/**
 * Make the data for the HTML report's script. Addresses are kept once and named by number, since one page can be in the
 * report thousands of times.
 * @param report The report
 * @return The data
 */
export function buildReportData(report: CheckReport): ReportData {
	const book = new AddressBook();
	const rows = report.urls.map((record) => getRow(record, book));
	const pageUrls = new Set(report.sitemap.map((page) => page.url));
	return {
		rows,
		lists: getLists(report.urls),
		anchors: report.brokenAnchors.map((anchor) => ({
			from: book.getIndex(anchor.from),
			to: book.getIndex(getAnchorAddress(anchor)),
			fragment: anchor.fragment,
			text: anchor.text,
		})),
		invalidLinks: report.invalidLinks.map((link) => ({ ...link, from: book.getIndex(link.from) })),
		pages: findIndexes(report.urls, (record) => pageUrls.has(record.url)),
		addresses: book.getAddresses(),
		hrefs: book.getHrefs(),
	};
}

/**
 * Make one address's row. Empty fields are left out, which makes the file much smaller.
 * @param record The address's record
 * @param book Where addresses are kept
 * @return The row
 */
function getRow(record: UrlRecord, book: AddressBook): ReportRow {
	return {
		address: book.getIndex(record.url),
		status: record.status,
		kind: record.kind,
		code: record.httpStatus ?? undefined,
		type: record.contentType || undefined,
		title: record.title || undefined,
		depth: record.depth ?? undefined,
		problem: describeUrl(record) || undefined,
		crawl: record.crawl ?? undefined,
		crawlError: record.crawlError ?? undefined,
		final: record.finalUrl === null ? undefined : book.getIndex(record.finalUrl),
		steps: record.redirects.length ? record.redirects.map((step) => [book.getIndex(step.url), step.status]) : undefined,
		places: record.referrers.length
			? record.referrers
					.slice(0, MAX_PLACES)
					.map((place) => [book.getIndex(place.from), shortenText(place.text, MAX_PLACE_TEXT_LENGTH)])
			: undefined,
		placeCount: record.referrerCount,
		mx: record.mx?.length ? record.mx : undefined,
	};
}

/**
 * Sort the addresses into the report's lists.
 * @param urls The report's records
 * @return The indexes of each list's records
 */
function getLists(urls: readonly UrlRecord[]): Record<ReportListId, number[]> {
	const lists = Object.entries(LIST_RULES).map(([id, isListed]) => [id, findIndexes(urls, isListed)]);
	return Object.fromEntries(lists) as Record<ReportListId, number[]>;
}

/**
 * Find the records that a rule holds for.
 * @param urls The records
 * @param isWanted The rule
 * @return Their indexes, in order
 */
function findIndexes(urls: readonly UrlRecord[], isWanted: (record: UrlRecord) => boolean): number[] {
	return urls.flatMap((record, i) => (isWanted(record) ? [i] : []));
}

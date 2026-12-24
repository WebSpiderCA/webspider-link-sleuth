import type { CheckedUrl, InvalidLink, Referrer, UrlKind } from "../types/report";

/** The most places to keep for one address, and the most invalid links. All are counted. */
const MAX_REFERRERS = 25;
const MAX_INVALID_LINKS = 100;

/** One address during the crawl. */
export type LinkEntry = {
	readonly record: CheckedUrl;
	/** The fewest clicks at which it was found as a page to visit, or null when only as a file. */
	linkDepth: number | null;
	/** Whether it waits for its turn to be opened as a page, or had it. */
	isPageQueued: boolean;
	/** The same for a check without opening it. */
	isCheckQueued: boolean;
	/** Whether a page is being opened that is known to be this one. Its links are read only once. */
	isClaimed: boolean;
	/** Whether the record has its result. */
	isSettled: boolean;
	/** Whether something uses it as a style sheet, which can load more files. */
	isCss: boolean;
	/** Whether its text was read for those files, or is being read. */
	isCssRead: boolean;
};

/** A way to an address. */
export type FoundPlace = {
	kind: UrlKind;
	/** Clicks from a start address. */
	depth: number;
	/** Whether it is a page to visit there, not a file the page uses. */
	isLink: boolean;
	/** The place, or null for a start address. */
	referrer: Referrer | null;
};

/**
 * LinkRecords keeps one record for each address a check finds, and what it can't make a record of.
 */
export class LinkRecords {
	private maxUrls: number;
	private entries: Map<string, LinkEntry>;
	private invalidLinks: InvalidLink[];
	private invalidLinkCount: number;
	private ignoredSchemes: Map<string, number>;
	private isTruncated: boolean;

	/**
	 * Create an empty list for one crawl.
	 * @param maxUrls The most addresses to keep (`--max-urls`)
	 */
	public constructor(maxUrls: number) {
		this.maxUrls = maxUrls;
		this.entries = new Map<string, LinkEntry>();
		this.invalidLinks = [];
		this.invalidLinkCount = 0;
		this.ignoredSchemes = new Map<string, number>();
		this.isTruncated = false;
	}

	/**
	 * Add an address, or another way to one that is there already.
	 * @param key The address, as its key
	 * @param place Where it was found. A start address always fits
	 * @return Its entry, or null when there is no room for another address
	 */
	public add(key: string, { kind, depth, isLink, referrer }: FoundPlace): LinkEntry | null {
		let entry = this.entries.get(key);
		if (!entry) {
			if (referrer && this.entries.size >= this.maxUrls) {
				this.isTruncated = true;
				return null;
			}
			entry = {
				record: makeRecord(key, kind, depth),
				linkDepth: null,
				isPageQueued: false,
				isCheckQueued: false,
				isClaimed: false,
				isSettled: false,
				isCss: false,
				isCssRead: false,
			};
			this.entries.set(key, entry);
		}
		const { record } = entry;
		// What is a page somewhere is a page, although it is also used as a file, until its answer says otherwise.
		if (kind === "page" && !entry.isSettled) record.kind = kind;
		record.depth = Math.min(record.depth ?? depth, depth);
		if (isLink) entry.linkDepth = Math.min(entry.linkDepth ?? depth, depth);
		if (referrer) addReferrer(record, referrer);
		return entry;
	}

	/** Count a link whose address can't be read, and keep the first ones. */
	public addInvalid(link: InvalidLink): void {
		this.invalidLinkCount++;
		if (this.invalidLinks.length < MAX_INVALID_LINKS) this.invalidLinks.push(link);
	}

	/** Count a link that can't be requested, such as "tel:". */
	public addIgnored(scheme: string): void {
		this.ignoredSchemes.set(scheme, (this.ignoredSchemes.get(scheme) ?? 0) + 1);
	}

	/** Get how many addresses there are. */
	public getCount(): number {
		return this.entries.size;
	}

	/** Check whether an address was left out because there was no room for it. */
	public hasLeftOut(): boolean {
		return this.isTruncated;
	}

	/** Get everything as the report wants it. */
	public getFindings(): {
		urls: CheckedUrl[];
		invalidLinks: InvalidLink[];
		invalidLinkCount: number;
		ignoredSchemes: Record<string, number>;
		truncated: boolean;
	} {
		return {
			urls: [...this.entries.values()].map((entry) => entry.record),
			invalidLinks: this.invalidLinks,
			invalidLinkCount: this.invalidLinkCount,
			ignoredSchemes: Object.fromEntries(this.ignoredSchemes),
			truncated: this.isTruncated,
		};
	}
}

/**
 * Make the record of an address that wasn't checked yet: when the crawl stops, it is already right.
 * @param url The address
 * @param kind What it is
 * @param depth Clicks from a start address
 * @return The record
 */
function makeRecord(url: string, kind: UrlKind, depth: number): CheckedUrl {
	return {
		url,
		status: "unchecked",
		kind,
		httpStatus: null,
		contentType: "",
		title: "",
		depth,
		finalUrl: null,
		redirects: [],
		error: null,
		reason: null,
		method: null,
		durationMs: null,
		size: null,
		crawl: null,
		crawlError: null,
		noindex: false,
		canonicalUrl: null,
		referrers: [],
		referrerCount: 0,
	};
}

/**
 * Note a place where an address was found, once for the same text and element on a page.
 * @param record The address's record
 * @param referrer The place
 */
function addReferrer(record: CheckedUrl, { from, text, tag }: Referrer): void {
	const { referrers } = record;
	if (referrers.some((other) => other.from === from && other.text === text && other.tag === tag)) return;
	record.referrerCount++;
	if (referrers.length < MAX_REFERRERS) referrers.push({ from, text, tag });
}

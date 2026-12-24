/**
 * What came of an address. "redirect" works too. "blocked" means that the site turned the checker away, so nobody knows
 * whether the address works. "unchecked" means that the check stopped before its turn, or couldn't be made.
 */
export type UrlStatus = "ok" | "redirect" | "broken" | "blocked" | "skipped" | "unchecked";

/** A page or a file of the site being checked, an address elsewhere, or a mail link. */
export type UrlKind = "page" | "asset" | "external" | "mailto";

/** How an address was checked: opened and read as a page, only asked for, or as a mail address. */
export type CheckMethod = "browser" | "request" | "mailto";

/** Why an address was skipped: a rule in robots.txt, a robots.txt that can't be read, a filter, or `--no-external`. */
export type SkipReason = "robots.txt" | "robots-unreachable" | "excluded" | "external";

/**
 * Whether a page's own links were read. "partial" leaves out some frames, and with "failed" they are all missing from
 * the report. "past-depth" pages were checked, but `--depth` says not to read them.
 */
export type CrawlState = "done" | "partial" | "failed" | "past-depth";

/** Why a check ended early. */
export type StopReason = "cancelled" | "failed";

/** A step on the way to where an address leads. */
export type RedirectStep = { url: string; status: number | null };

/** A place where an address was found. */
export type Referrer = {
	/** The address of the page or style sheet. */
	from: string;
	/** What a person would call the link. Empty when there is nothing. */
	text: string;
	/** The element, such as "a" or "img:srcset", or "css". */
	tag: string;
};

/** One address of the report. */
export type UrlRecord = {
	/** The address as `getUrlKey` gives it, or the whole address of a mail link. */
	url: string;
	status: UrlStatus;
	kind: UrlKind;
	/** The last answer's HTTP status, or null when there was no answer. */
	httpStatus: number | null;
	/** Such as "text/html". Empty when it is unknown. */
	contentType: string;
	title: string;
	/** Clicks from a start address. */
	depth: number | null;
	/** Where redirects led, or null when there were none. */
	finalUrl: string | null;
	/** Every step before `finalUrl`, this address first. */
	redirects: RedirectStep[];
	/** Why it is broken or blocked, why robots.txt couldn't be read, or why the address couldn't be checked. */
	error: string | null;
	/** Why it was skipped. */
	reason: SkipReason | null;
	/** Null when it wasn't checked. */
	method: CheckMethod | null;
	/** How long it took to answer. */
	durationMs: number | null;
	/** The size the site gave, in bytes. */
	size: number | null;
	/** Null when it isn't a page to read: a file, another site, a redirect, or not checked. */
	crawl: CrawlState | null;
	/** Why the page's links weren't read, or not all of them. */
	crawlError: string | null;
	/** Whether the page asks search engines to leave it out. */
	noindex: boolean;
	/** The address the page calls its main one. */
	canonicalUrl: string | null;
	/** The first places it was found. */
	referrers: Referrer[];
	/** How many places it was found in all. */
	referrerCount: number;
	/** How many links lead to a part of this page that isn't there. */
	brokenAnchors: number;
	/** The mail servers of a mail link's domain. */
	mx?: string[];
};

/** One address as the check found it. */
export type CheckedUrl = Omit<UrlRecord, "brokenAnchors">;

/** A link to a part of a page that isn't there. */
export type BrokenAnchor = {
	from: string;
	/** The page's address, without the fragment. */
	to: string;
	/** The missing part's name, decoded and without its "#". */
	fragment: string;
	text: string;
};

/** A link whose address can't be read. */
export type InvalidLink = { raw: string; from: string; text: string };

/** A page of the site for the sitemap. */
export type SitemapEntry = { url: string; title: string; depth: number | null };

/** The settings that change what is checked. No header or cookie values, no user agent and no paths. */
export type CheckReportOptions = {
	/** Null when there is no limit. */
	depth: number | null;
	concurrency: number;
	delayMs: number;
	timeoutMs: number;
	waitMs: number;
	maxUrls: number;
	include: string[];
	exclude: string[];
	sameDomain: boolean;
	ignoreRobots: boolean;
	ignoreHttpsErrors: boolean;
	noExternal: boolean;
	checkAnchors: boolean;
	checkMailto: boolean;
	blockMedia: boolean;
	headed: boolean;
	/** Its name, never its path. */
	browser: string;
	lang: string;
};

/** What a check found, before it is made into a report. */
export type CheckFindings = {
	startUrls: string[];
	/** ISO 8601 times in UTC. */
	startedAt: string;
	finishedAt: string;
	durationMs: number;
	options: CheckReportOptions;
	/** One for each address, in any order. */
	urls: CheckedUrl[];
	/** Each once. */
	brokenAnchors: BrokenAnchor[];
	/** The first ones, when there are many. */
	invalidLinks: InvalidLink[];
	/** How many there were in all. */
	invalidLinkCount: number;
	/** How many links had a scheme that can't be checked, such as `{ "tel:": 3 }`. */
	ignoredSchemes: Record<string, number>;
	/** Whether addresses were left out because `--max-urls` was reached. */
	truncated: boolean;
	/** Null when the check ran to its end. */
	stopReason: StopReason | null;
	/** What went wrong, when the reason is "failed". */
	stopError: string | null;
};

/** The numbers of a report. */
export type CheckSummary = {
	total: number;
	ok: number;
	broken: number;
	blocked: number;
	redirect: number;
	skipped: number;
	unchecked: number;
	mailto: number;
	/** Pages whose links were read, or some of them. */
	pagesCrawled: number;
	/** Pages whose links weren't read, or not all of them, because something went wrong. */
	pagesUnread: number;
	pagesPastDepth: number;
	assetsChecked: number;
	externalChecked: number;
	brokenAnchors: number;
	invalidLinks: number;
	ignoredSchemes: Record<string, number>;
	truncated: boolean;
	stopReason: StopReason | null;
	/** Whether the report is missing something the check should have covered. `getPartialReasons` says what. */
	isPartial: boolean;
};

/** A finished report: what `report.json` holds. */
export type CheckReport = Omit<CheckFindings, "urls" | "invalidLinkCount"> & {
	tool: "webspider";
	version: string;
	mode: "check";
	summary: CheckSummary;
	/** Every address: broken, blocked, unchecked, redirects, skipped, then the rest. */
	urls: UrlRecord[];
	/** The records with that status or kind, again. */
	broken: UrlRecord[];
	blocked: UrlRecord[];
	redirects: UrlRecord[];
	mailto: UrlRecord[];
	/** The pages that belong in a sitemap. */
	sitemap: SitemapEntry[];
};

/** Where a report's files are. */
export type CheckReportFiles = {
	html: string;
	json: string;
	csv: string;
	broken: string;
	sitemap: string;
	/** The sitemap's other files, when one isn't enough. */
	moreSitemaps: string[];
};

/** The lists of addresses in the HTML report. */
export type ReportListId = "broken" | "blocked" | "unread" | "skipped" | "redirects" | "mailto" | "all";

/** One address in the HTML report. What is left out is unknown or empty. An `address` is an index in `addresses`. */
export type ReportRow = {
	address: number;
	status: UrlStatus;
	kind: UrlKind;
	code?: number;
	type?: string;
	title?: string;
	depth?: number;
	/** What is wrong with it, or why it was skipped, for people to read. */
	problem?: string;
	crawl?: CrawlState;
	crawlError?: string;
	/** The address it leads to. */
	final?: number;
	/** The address and status of each step before that. */
	steps?: [address: number, status: number | null][];
	/** The address and link text of the first places it was found. */
	places?: [address: number, text: string][];
	placeCount: number;
	mx?: string[];
};

/** What the script in the HTML report gets. */
export type ReportData = {
	/** Every address in the report, once. */
	addresses: string[];
	/** What to link to, for the few addresses that aren't their own link. Null when it mustn't be clickable. */
	hrefs: Record<number, string | null>;
	rows: ReportRow[];
	/** The rows of each list, in order. */
	lists: Record<ReportListId, number[]>;
	anchors: { from: number; to: number; fragment: string; text: string }[];
	invalidLinks: { raw: string; from: number; text: string }[];
	/** The rows of the site's pages. */
	pages: number[];
};

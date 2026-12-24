import type { BrowserCookie, RedirectHop } from "./browser";
import type { UrlKind, UrlStatus } from "./report";

/** The settings of a crawl, checked for their types and ranges already. */
export type CrawlOptions = {
	/** The start addresses as the user gave them. They may hold a user name and password. */
	startUrls: readonly string[];
	/** The most clicks from a start address, or null for no limit. */
	depth: number | null;
	/** The most pages, and the most requests outside pages, at once. */
	concurrency: number;
	/** The shortest time between two requests to one site, in milliseconds. */
	delayMs: number;
	timeoutMs: number;
	/** An extra wait for each page once it is ready, in milliseconds. */
	waitMs: number;
	/** The most addresses to record. Start addresses always fit. */
	maxUrls: number;
	include: readonly string[];
	exclude: readonly string[];
	/** Whether hosts below a start address's host belong to the site too. */
	sameDomain: boolean;
	ignoreRobots: boolean;
	ignoreHttpsErrors: boolean;
	blockMedia: boolean;
	hasWindow: boolean;
	/** The browser's name to show, and its program. */
	browser: { name: string; path: string };
	/** Such as "en-US". */
	lang: string;
	/** Replaces the whole user agent. */
	userAgent?: string;
	headers: Readonly<Record<string, string>>;
	cookies: readonly BrowserCookie[];
	/** A folder that keeps the browser's logins from run to run. */
	profileDir?: string;
};

/** The settings of a link check. */
export type CheckOptions = CrawlOptions & {
	/** The folder for the report. */
	outputDir: string;
	/** Skip addresses on other sites. */
	noExternal: boolean;
	/** Look up the parts of pages that links lead to. */
	checkAnchors: boolean;
	/** Look up the domains of mail links. */
	checkMailto: boolean;
};

/** What a crawl is doing: starting the browser, crawling, or writing its results. */
export type CrawlPhase = "starting" | "crawling" | "writing";

/** The counts so far. */
export type CrawlProgress = {
	/** Addresses found. It grows during the crawl. */
	found: number;
	/** Addresses with a result, skipped ones included. */
	finished: number;
	broken: number;
	blocked: number;
	/** Pages whose links were read. */
	pagesRead: number;
};

/** The result of one address. */
export type CrawlResult = {
	/** The address, without user name and password. Its query can hold secrets: don't write it to a log as it is. */
	url: string;
	status: UrlStatus;
	kind: UrlKind;
	httpStatus: number | null;
	/** What is wrong with it, or why it was skipped, in one line. Empty when there is nothing to say. */
	problem: string;
};

/**
 * What a crawl tells while it runs. Each phase comes once, a result as soon as it is known, and progress at most four
 * times a second and once at the end. Listeners must return at once.
 */
export type CrawlEvent =
	{ type: "phase"; phase: CrawlPhase } | ({ type: "result" } & CrawlResult) | ({ type: "progress" } & CrawlProgress);

/** Gets the events of a crawl. */
export type CrawlListener = (event: CrawlEvent) => void;

/**
 * Why an address couldn't be reached. "dropped": the connection broke, which may not happen again. "timeout": nothing came in
 * time. "unreachable": there is no such host, it refused, its certificate is bad, or its redirects never ended.
 */
export type RequestFailure = "dropped" | "timeout" | "unreachable";

/** What came of an address: the last answer, and how it was reached. */
export type Answer = {
	/** The address that answered last, as its key. When there was no answer: the one that didn't. */
	finalUrl: string;
	/** Null when there was no answer. */
	status: number | null;
	/** Names are in lower case. */
	headers: Record<string, string>;
	/** Such as "text/html". Empty when it is unknown. */
	contentType: string;
	/** Every step before `finalUrl`. */
	redirects: RedirectHop[];
	/** Why there was no answer, or that the redirects never ended. Null when neither is so. */
	error: string | null;
	/** How long the answer took, without the waits before the requests. */
	durationMs: number;
};

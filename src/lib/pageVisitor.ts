import type { PageLoad } from "../types/browser";
import type { Logger } from "../types/logger";
import type { RobotsDecision } from "../types/robots";
import type { PagePool } from "./pagePool";
import type { RobotsChecker } from "./robotsChecker";
import type { SiteAccess } from "./siteAccess";
import type { SiteDelay } from "./siteDelay";
import type { Page } from "playwright-core";

import { sleep } from "./cancel";
import { getErrorMessage } from "./errors";
import { formatDuration } from "./format";
import { LostPageError, loadPage } from "./pageLoader";

/** The site asks for fewer requests. */
const HTTP_TOO_MANY_REQUESTS = 429;
/** How opening a page fails when the connection broke, which may not happen again. */
const DROPPED_PATTERN =
	/net::ERR_(?:CONNECTION_(?:RESET|CLOSED|ABORTED)|EMPTY_RESPONSE|NETWORK_CHANGED|NETWORK_IO_SUSPENDED|HTTP2_PROTOCOL_ERROR|QUIC_PROTOCOL_ERROR|INCOMPLETE_CHUNKED_ENCODING|CONTENT_LENGTH_MISMATCH)/;
/** How it fails when the browser is being closed, which takes a moment: its pages go first. */
const CLOSING_PATTERN = /net::ERR_ABORTED|has been closed|Target closed/;
/** How long to wait then, in steps, until Playwright knows that the browser is gone. */
const CLOSING_WAIT_MS = 100;
const MAX_CLOSING_WAITS = 30;
/** The address at the end of Playwright's message, which a report shows already. */
const ERROR_ADDRESS_PATTERN = / at https?:\S+$/;
/** The wait before a page is opened again. */
const RETRY_WAIT_MS = 1000;

/** What a visitor works with. */
type PageVisitorTools = {
	pool: PagePool;
	access: SiteAccess;
	siteDelay: SiteDelay;
	robots: RobotsChecker;
	logger: Logger;
	/** Says whether the browser still runs. When it doesn't, a failed page says nothing about the site. */
	isBrowserRunning: () => boolean;
};

type PageVisitorOptions = {
	timeoutMs: number;
	waitMs: number;
	/** The user's own delay between requests: a site that asks for a longer one is worth a line in the log. */
	delayMs: number;
	/** Cancels the crawl. */
	signal?: AbortSignal;
	/** Waits before a second try. Tests replace it. */
	sleep?: typeof sleep;
};

/** What came of opening a page: what was read of it, or why it didn't open. */
export type PageVisit<T> =
	| { load: PageLoad; content: T; durationMs: number }
	| {
			load: null;
			error: string;
			/** Whether the page did open, but sent the browser on to where nothing opens. */
			isLost: boolean;
			durationMs: number;
	  };

/**
 * PageVisitor opens the pages of a site: only those its robots.txt allows, each when its turn has come, and once more
 * when a failure may pass.
 */
export class PageVisitor {
	private tools: PageVisitorTools;
	private options: PageVisitorOptions;
	private sleep: typeof sleep;
	/** The hosts and origins the log has a line about: one is enough. */
	private reported: Set<string>;

	/**
	 * Create the visitor for one crawl.
	 * @param tools What it works with
	 * @param options The time limits, and what cancels the crawl
	 */
	public constructor(tools: PageVisitorTools, options: PageVisitorOptions) {
		this.tools = tools;
		this.options = options;
		this.sleep = options.sleep ?? sleep;
		this.reported = new Set<string>();
	}

	/**
	 * Ask a site's robots.txt whether an address may be requested, and keep to the delay the site asks for from now on.
	 * @param url The address
	 * @param isStart Whether the user gave it: it is always allowed then
	 * @return A promise that resolves to the decision. It rejects when the browser is gone, and with the signal's reason
	 * when the crawl is cancelled
	 */
	public async checkRobots(url: URL, isStart = false): Promise<RobotsDecision> {
		const { robots, siteDelay, logger, isBrowserRunning } = this.tools;
		const decision = await robots.check(url);
		if (!decision.isAllowed && decision.reason === "unreachable") {
			// The request needs the browser's cookies, so a browser that is gone looks like a site that is.
			await this.waitIfClosing(decision.error);
			if (!isBrowserRunning()) throw new Error(decision.error);
		}
		const crawlDelayMs = await robots.getCrawlDelayMs(url);
		siteDelay.setCrawlDelay(url, crawlDelayMs);
		if (crawlDelayMs > this.options.delayMs && this.isNews(url.hostname)) {
			const delay = formatDuration(crawlDelayMs);
			logger.info(`${url.hostname} asks for ${delay} between two requests (Crawl-delay in robots.txt).`);
		}
		if (!decision.isAllowed && decision.reason === "unreachable" && this.isNews(url.origin)) {
			logger.warn(`The pages of ${url.origin} can't be crawled: ${decision.error}`);
		}
		return isStart ? { isAllowed: true } : decision;
	}

	/**
	 * Open an address in a page of its own, and read it.
	 * @param url The address
	 * @param read Reads what the page shows, whatever it is. The page is closed after it
	 * @param onOpen Gets each page before it opens anything, to listen to it. A second try has a page of its own
	 * @return A promise that resolves to what `read` gave, or to why there was no page. It rejects when `read` does, when
	 * the browser is gone, and with the signal's reason when the crawl is cancelled
	 */
	public async visit<T>(
		url: URL,
		read: (page: Page, load: PageLoad) => Promise<T>,
		onOpen?: (page: Page) => void,
	): Promise<PageVisit<T>> {
		const runTry = (canRetry: boolean): Promise<PageVisit<T> | null> =>
			this.tools.pool.run((page) => {
				onOpen?.(page);
				return this.tryVisit(page, url, read, canRetry);
			});
		try {
			const visit = await runTry(true);
			if (visit) return visit;
			await this.sleep(RETRY_WAIT_MS, this.options.signal);
			// Never null: only the first try can ask for another one.
			return (await runTry(false))!;
		} catch (err) {
			// The page may not even have opened. The caller asks next whether the browser is gone.
			await this.waitIfClosing(err);
			throw err;
		}
	}

	/**
	 * Open an address in a page, and read it.
	 * @param page A page that has shown nothing yet
	 * @param url The address
	 * @param read Reads what the page shows
	 * @param canRetry Whether there may be another try
	 * @return A promise that resolves to what came of it, or to null when it is worth another try
	 */
	private async tryVisit<T>(
		page: Page,
		url: URL,
		read: (page: Page, load: PageLoad) => Promise<T>,
		canRetry: boolean,
	): Promise<PageVisit<T> | null> {
		const { access, isBrowserRunning } = this.tools;
		const { timeoutMs, waitMs, signal } = this.options;
		let startedAt = performance.now();
		const getDurationMs = (): number => Math.round(performance.now() - startedAt);
		let load: PageLoad;
		try {
			load = await access.run(url, () => {
				startedAt = performance.now();
				return loadPage(page, url.href, { timeoutMs, waitMs, signal });
			});
		} catch (err) {
			signal?.throwIfAborted();
			await this.waitIfClosing(err);
			const error = getErrorMessage(err).replace(ERROR_ADDRESS_PATTERN, "");
			// Without the address here too: this message goes to the log.
			if (!isBrowserRunning()) throw new Error(error, { cause: err });
			if (canRetry && DROPPED_PATTERN.test(error)) return null;
			return { load: null, error, isLost: err instanceof LostPageError, durationMs: getDurationMs() };
		}
		const durationMs = getDurationMs();
		if (load.status === HTTP_TOO_MANY_REQUESTS && canRetry) {
			if (access.pauseAfterRefusal(new URL(load.finalUrl), load.headers)) return null;
		}
		return { load, content: await read(page, load), durationMs };
	}

	/**
	 * Wait until a browser that is closing is gone, if that is how a page failed.
	 * @param err How it failed
	 * @return A promise that resolves when the browser is gone or doesn't seem to go, and rejects with the signal's reason
	 * when the crawl is cancelled
	 */
	private async waitIfClosing(err: unknown): Promise<void> {
		if (!CLOSING_PATTERN.test(String(err))) return;
		for (let i = 0; i < MAX_CLOSING_WAITS && this.tools.isBrowserRunning(); i++) {
			await this.sleep(CLOSING_WAIT_MS, this.options.signal);
		}
	}

	/**
	 * Check whether the log has no line about a host or origin yet, and note that it has now.
	 * @param name The host or origin
	 * @return True the first time
	 */
	private isNews(name: string): boolean {
		if (this.reported.has(name)) return false;
		this.reported.add(name);
		return true;
	}
}

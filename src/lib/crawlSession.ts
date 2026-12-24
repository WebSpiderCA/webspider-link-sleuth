import type { CrawlOptions } from "../types/crawl";
import type { Logger } from "../types/logger";
import type { CrawlScope } from "./crawlScope";

import { validateHeaderName, validateHeaderValue } from "node:http";

import { BrowserClient } from "./browserClient";
import { getErrorMessage } from "./errors";
import { HttpClient } from "./httpClient";
import { PageClient } from "./pageClient";
import { PagePool } from "./pagePool";
import { PageVisitor } from "./pageVisitor";
import { stopRequests } from "./requestRules";
import { RobotsChecker } from "./robotsChecker";
import { SiteAccess } from "./siteAccess";
import { SiteClient } from "./siteClient";
import { SiteDelay } from "./siteDelay";

/** A started crawl: the browser, and what makes its requests. */
export type CrawlSession = {
	/** Aborts when the user cancels the crawl, and when `stop` or `close` ends it. */
	signal: AbortSignal;
	/** Opens pages. */
	visitor: PageVisitor;
	/** Makes the requests that don't open a page. */
	client: SiteClient;
	/** Whether the browser still runs. When it doesn't, call `stop`: a failure then says nothing about the site. */
	isBrowserRunning: () => boolean;
	/**
	 * End the crawl early: every wait ends, and nothing new starts.
	 * @param reason What went wrong
	 */
	stop: (reason: Error) => void;
	/**
	 * End every wait, the browser and every connection.
	 * @return A promise that resolves when that is done. It never rejects: a browser that doesn't end is in the log
	 */
	close: () => Promise<void>;
};

/**
 * Start what a crawl of a site needs. When this fails, nothing is left running.
 * @param scope Where it starts, and what belongs to the site
 * @param options The crawl's settings
 * @param logger Gets what the user should know while it runs
 * @param signal Cancels the crawl
 * @return A promise that resolves to the session, which the caller must close. It rejects when a setting can't be used or
 * the browser doesn't start, and with the signal's reason when the crawl is cancelled meanwhile
 */
export async function startCrawl(
	scope: CrawlScope,
	options: CrawlOptions,
	logger: Logger,
	signal?: AbortSignal,
): Promise<CrawlSession> {
	validateHeaders({ ...options.headers, ...(options.userAgent && { "user-agent": options.userAgent }) });
	const { timeoutMs, waitMs, delayMs, ignoreHttpsErrors } = options;
	const stopper = new AbortController();
	const crawlSignal = signal ? AbortSignal.any([signal, stopper.signal]) : stopper.signal;
	const isOwnUrl = (url: URL): boolean => scope.isOwnUrl(url);

	const browser = await new BrowserClient().launch({
		browserPath: options.browser.path,
		startUrls: scope.getStartUrls(),
		isOwnUrl,
		headers: options.headers,
		cookies: options.cookies,
		login: scope.getLogin(),
		userAgent: options.userAgent,
		locale: options.lang,
		profileDir: options.profileDir,
		hasWindow: options.hasWindow,
		ignoreHttpsErrors,
		blockMedia: options.blockMedia,
		timeoutMs,
		signal: crawlSignal,
	});

	const httpClient = new HttpClient({ ignoreHttpsErrors });
	const siteDelay = new SiteDelay(delayMs, { signal: crawlSignal });
	const access = new SiteAccess(siteDelay, logger, isOwnUrl, { signal: crawlSignal });
	const identity = {
		userAgent: browser.userAgent,
		lang: options.lang,
		login: scope.getLogin(),
		getOwnHeaders: browser.getOwnHeaders,
		getCookies: (url: URL) => browser.context.cookies(url.href),
	};
	// Pages of its own: one that is open can need a robots.txt before it is read.
	const requestPool = new PagePool(browser.context, options.concurrency, crawlSignal);
	const pageClient = new PageClient(requestPool, { isBrowserRunning: browser.isRunning, signal: crawlSignal });
	const client = new SiteClient(httpClient, pageClient, access, identity, { timeoutMs, signal: crawlSignal });
	const robots = new RobotsChecker((address) => client.fetchRobots(address), {
		isIgnored: options.ignoreRobots,
		signal: crawlSignal,
	});
	const hasRequestRules = options.blockMedia || Object.keys(options.headers).length > 0;
	const beforeClose = hasRequestRules ? stopRequests : undefined;
	const pool = new PagePool(browser.context, options.concurrency, crawlSignal, beforeClose);
	const visitor = new PageVisitor(
		{ pool, access, siteDelay, robots, logger, isBrowserRunning: browser.isRunning },
		{ timeoutMs, waitMs, delayMs, signal: crawlSignal },
	);

	return {
		signal: crawlSignal,
		visitor,
		client,
		isBrowserRunning: browser.isRunning,
		stop: (reason) => stopper.abort(reason),
		close: async () => {
			// First: a request that ends here would otherwise be made once more.
			stopper.abort(new Error("The crawl has ended."));
			httpClient.close();
			try {
				await browser.close();
			} catch (err) {
				logger.warn(`WARN: ${getErrorMessage(err)}`);
			}
		},
	};
}

/**
 * Check that headers can be sent. One that can't would otherwise make every address look broken.
 * @param headers The user's headers. It throws when one is wrong, without its value, which may be a secret
 */
function validateHeaders(headers: Readonly<Record<string, string>>): void {
	for (const [name, value] of Object.entries(headers)) {
		try {
			validateHeaderName(name);
			validateHeaderValue(name, value);
		} catch (err) {
			throw new Error(`The header "${name}" can't be sent. Check the characters in its name and value.`, {
				cause: err,
			});
		}
	}
}

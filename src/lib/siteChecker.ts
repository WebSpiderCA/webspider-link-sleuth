import type { PageLoad } from "../types/browser";
import type { Answer, CheckOptions } from "../types/crawl";
import type { Logger } from "../types/logger";
import type { BrokenAnchor, StopReason } from "../types/report";
import type { CrawlReporter } from "./crawlProgress";
import type { CrawlScope } from "./crawlScope";
import type { CrawlSession } from "./crawlSession";
import type { LinkEntry } from "./linkRecords";
import type { MailChecker } from "./mailChecker";
import type { PageReading } from "./pageReading";
import type { PageVisit } from "./pageVisitor";
import type { Page } from "playwright-core";

import { AnchorChecker } from "./anchorChecker";
import { getAnswerResult, getRedirectResult, getRefusedResult, isHtmlAnswer, makeResult } from "./checkResults";
import { CrawlPlan } from "./crawlPlan";
import { getErrorMessage } from "./errors";
import { findCssFileLinks, findPageLinks } from "./foundLinks";
import { LinkChecker } from "./linkChecker";
import { LinkRecords } from "./linkRecords";
import { readPage } from "./pageReading";
import { parseHttpUrl } from "./url";
import { WorkQueue } from "./workQueue";

/** The `tag` of an address a script went to while its page was read. */
const SCRIPT_TAG = "script";

/** What a checker works with. */
type SiteCheckerTools = {
	session: CrawlSession;
	scope: CrawlScope;
	mailChecker: MailChecker;
	reporter: CrawlReporter;
	logger: Logger;
};

/** What a crawl found, and how it ended. */
export type CrawlFindings = ReturnType<LinkRecords["getFindings"]> & {
	brokenAnchors: BrokenAnchor[];
	stopReason: StopReason | null;
	stopError: string | null;
};

/** What a visit to a page gave: the entry of the address that answered, and what was read there. */
type ReadVisit = {
	/** Null when there was no room for it. */
	target: LinkEntry | null;
	/** Null when there was nothing to read, or it wasn't ours to read. */
	reading: PageReading | null;
	/** Whether the redirect itself leads to a part of the page. */
	hasFragment: boolean;
};

/**
 * SiteChecker crawls a site: it opens its pages level by level, checks everything they link to, and keeps what it
 * finds. One is for one crawl.
 */
export class SiteChecker {
	private tools: SiteCheckerTools;
	private options: CheckOptions;
	private linkChecker: LinkChecker;
	private records: LinkRecords;
	private anchors: AnchorChecker;
	/** Pages, and what is checked without opening it. Apart, so that a slow site elsewhere doesn't hold up the pages. */
	private pageQueue: WorkQueue;
	private checkQueue: WorkQueue;
	private plan: CrawlPlan;
	private stopError: string | null;

	/**
	 * Create the checker for one crawl.
	 * @param tools What it works with
	 * @param options The check's settings
	 */
	public constructor(tools: SiteCheckerTools, options: CheckOptions) {
		const { session, scope, reporter, logger } = tools;
		const { signal } = session;
		this.tools = tools;
		this.options = options;
		this.linkChecker = new LinkChecker(session.client, logger, { timeoutMs: options.timeoutMs, signal });
		this.records = new LinkRecords(options.maxUrls);
		this.anchors = new AnchorChecker();
		this.pageQueue = new WorkQueue(options.concurrency, signal);
		this.checkQueue = new WorkQueue(options.concurrency, signal);
		const { records, anchors } = this;
		const startCheck = (entry: LinkEntry, isCss: boolean): void => this.queueCheck(entry, isCss);
		this.plan = new CrawlPlan({ scope, records, anchors, reporter, logger, startCheck }, options);
		this.stopError = null;
	}

	/**
	 * Crawl the site.
	 * @return A promise that resolves to what was found, also when the crawl was cancelled or the browser stopped
	 */
	public async runCrawl(): Promise<CrawlFindings> {
		this.plan.addStarts();
		await this.processLevels();
		const isCancelled = this.tools.session.signal.aborted && this.stopError === null;
		return {
			...this.records.getFindings(),
			brokenAnchors: this.anchors.getBroken(),
			stopReason: this.stopError === null ? (isCancelled ? "cancelled" : null) : "failed",
			stopError: this.stopError,
		};
	}

	/**
	 * Open all pages of one level before those of the next. A page's depth is then its real distance from the start,
	 * and not that of whichever link to it was read first.
	 * @return A promise that resolves when nothing is left to do
	 */
	private async processLevels(): Promise<void> {
		for (;;) {
			let entries = this.plan.takeLevel();
			if (!entries) {
				await this.checkQueue.waitUntilIdle();
				// The checks can have found another page.
				entries = this.plan.takeLevel();
				if (!entries) return;
			}
			for (const entry of entries) {
				this.pageQueue.add(
					() => this.checkPage(entry),
					(err) => this.handleFailure(entry, err),
				);
			}
			await this.pageQueue.waitUntilIdle();
		}
	}

	/**
	 * Open a page, and take over what it links to.
	 * @param entry The page's address
	 * @return A promise that resolves when its links are waiting for their turn
	 */
	private async checkPage(entry: LinkEntry): Promise<void> {
		// Another address led to it meanwhile, and it was read then.
		if (entry.isClaimed) return;
		entry.isClaimed = true;
		const { visitor } = this.tools.session;
		const url = new URL(entry.record.url);
		const decision = await visitor.checkRobots(url, this.tools.scope.isStart(url));
		if (!decision.isAllowed) {
			this.plan.settle(entry, getRefusedResult(decision));
			return;
		}
		const visit = await visitor.visit(url, (page, load) => this.readVisit(entry, page, load));
		if (visit.load === null) {
			await this.checkUnopened(entry, visit);
			return;
		}

		const { load, durationMs, content } = visit;
		const { target, reading, hasFragment } = content;
		const answer: Answer = { ...load, error: null, durationMs };
		if (target !== entry && !hasFragment) this.anchors.addRedirect(entry.record.url, load.finalUrl);
		if (!target || !reading) {
			this.plan.settleAnswer(entry, answer, "browser");
			return;
		}
		if (target !== entry) this.plan.settle(entry, getRedirectResult(answer, "browser"));
		this.settleReading(target, answer, reading);
	}

	/**
	 * Look at a page that has loaded, and read it when it is a page of the site whose turn it is.
	 * @param entry The address that was opened
	 * @param page The page
	 * @param load How it was loaded
	 * @return A promise that resolves to what was read
	 */
	private async readVisit(entry: LinkEntry, page: Page, load: PageLoad): Promise<ReadVisit> {
		const { scope, session, logger } = this.tools;
		const url = new URL(entry.record.url);
		const finalUrl = new URL(load.finalUrl);
		const isStart = scope.isStart(url);
		if (isStart && !scope.followStart(url, finalUrl)) {
			logger.warn(`WARN: ${entry.record.url} leads to another site, which isn't crawled: ${load.finalUrl}`);
		}
		const isMoved = load.finalUrl !== entry.record.url;
		const target = isMoved ? this.plan.addTarget(entry, load.finalUrl) : entry;
		const visit = { target, reading: null, hasFragment: Boolean(parseHttpUrl(page.url())?.hash) };
		if (!target || !load.isHtml || !isHtmlAnswer({ ...load, error: null }) || !scope.isOwnUrl(finalUrl)) return visit;
		if (isMoved) {
			// The filters don't hold for a start address, so not for where it leads either.
			if (!isStart && this.plan.getSkipReason(finalUrl)) return visit;
			const decision = await session.visitor.checkRobots(finalUrl, isStart);
			// Looked at after the wait: it may have had its own turn meanwhile.
			if (target.isClaimed) return visit;
			if (!decision.isAllowed) {
				this.plan.settle(target, getRefusedResult(decision));
				return visit;
			}
			target.isClaimed = true;
			target.isPageQueued = true;
		}
		const isOwnUrl = (other: URL): boolean => scope.isOwnUrl(other);
		const { timeoutMs } = this.options;
		return { ...visit, reading: await readPage(page, load, { timeoutMs, isOwnUrl, signal: session.signal }) };
	}

	/**
	 * Ask directly for a page that Chrome couldn't open. When that works, its links are missing, but the links to it are
	 * fine.
	 * @param entry The page's address
	 * @param visit Why it didn't open
	 * @return A promise that resolves when the result is known
	 */
	private async checkUnopened(entry: LinkEntry, visit: Extract<PageVisit<unknown>, { load: null }>): Promise<void> {
		const { error, isLost, durationMs } = visit;
		if (isLost) {
			this.plan.settle(entry, makeResult({ status: "broken", method: "browser", error, durationMs }));
			return;
		}
		// Chrome has tried more than once already.
		const answer = await this.linkChecker.confirm(new URL(entry.record.url), false);
		// Chrome's own words, as for other pages.
		if (answer.status === null) answer.error = error;
		if (answer.finalUrl === entry.record.url && isHtmlAnswer(answer)) {
			this.plan.settle(entry, { ...getAnswerResult(answer, "request"), crawl: "failed", crawlError: error });
			return;
		}
		// Where it leads is opened as a page of its own, if it is one.
		this.plan.settleAnswer(entry, answer, "request");
	}

	/**
	 * Check an address without opening it.
	 * @param entry The address
	 * @param isCss Whether it is used as a style sheet
	 * @return A promise that resolves when the result is known
	 */
	private async checkLink(entry: LinkEntry, isCss: boolean): Promise<void> {
		if (entry.isPageQueued || entry.isSettled) return;
		const { record } = entry;
		const url = new URL(record.url);
		// A page past the depth: robots.txt holds for it as for any other page.
		if (record.kind === "page") {
			const decision = await this.tools.session.visitor.checkRobots(url);
			if (!decision.isAllowed) {
				this.plan.settle(entry, getRefusedResult(decision));
				return;
			}
		}
		const answer = await this.linkChecker.check(url, isCss);
		// It was found as a page to open meanwhile, or another address led to it.
		if (entry.isPageQueued || entry.isSettled) return;
		this.plan.settleAnswer(entry, answer, "request");
		if (answer.content) this.plan.addLinks(findCssFileLinks(answer.content, answer.finalUrl), (record.depth ?? 0) + 1);
	}

	/**
	 * Check a mail link.
	 * @param entry Its address
	 * @return A promise that resolves when the result is known
	 */
	private async checkMail(entry: LinkEntry): Promise<void> {
		const result = await this.tools.mailChecker.check(new URL(entry.record.url));
		this.plan.settle(entry, makeResult({ ...result, method: "mailto" }));
	}

	/**
	 * Record a page that was read, and take over its links.
	 * @param entry The page
	 * @param answer Its answer
	 * @param reading What was read
	 */
	private settleReading(entry: LinkEntry, answer: Answer, reading: PageReading): void {
		const { content, isWhole, crawl, crawlError, nextUrl } = reading;
		const { url } = entry.record;
		const result = getAnswerResult(answer, "browser");
		this.plan.settle(entry, {
			...result,
			kind: "page",
			title: content?.title ?? "",
			crawl,
			crawlError,
			noindex: result.noindex || (content?.isNoindex ?? false),
			canonicalUrl: content?.canonicalUrl ?? null,
		});
		const depth = (entry.linkDepth ?? 0) + 1;
		if (nextUrl) {
			this.plan.addLink({ url: nextUrl, kind: "link", from: url, text: "", tag: SCRIPT_TAG, isCss: false }, depth);
		}
		if (!content) return;
		this.tools.reporter.addPageRead();
		if (isWhole && this.options.checkAnchors) this.anchors.addPage(url, content.ids);
		const isOwnUrl = (other: URL): boolean => this.tools.scope.isOwnUrl(other);
		this.plan.addLinks(findPageLinks(content, url, isOwnUrl), depth);
	}

	/**
	 * Let a check wait for its turn.
	 * @param entry What is checked
	 * @param isCss Whether it is used as a style sheet
	 */
	private queueCheck(entry: LinkEntry, isCss: boolean): void {
		const isMail = entry.record.kind === "mailto";
		this.checkQueue.add(
			() => (isMail ? this.checkMail(entry) : this.checkLink(entry, isCss)),
			(err) => this.handleFailure(entry, err),
		);
	}

	/**
	 * Handle a check that failed for a reason of its own: a cancel, a browser that is gone, or a mistake in this program.
	 * None says anything about the address, so it counts as not checked.
	 * @param entry What was checked
	 * @param err The error
	 */
	private handleFailure(entry: LinkEntry, err: unknown): void {
		const { session, logger } = this.tools;
		if (session.signal.aborted) return;
		const message = getErrorMessage(err);
		if (!session.isBrowserRunning()) {
			this.stopError = "The browser stopped unexpectedly";
			logger.error(`ERROR: ${this.stopError}. The check ends here: ${message}`);
			session.stop(new Error(this.stopError));
			return;
		}
		logger.error(`ERROR: ${entry.record.url} couldn't be checked: ${message}`);
		this.plan.settle(entry, makeResult({ status: "unchecked", error: message }));
	}
}

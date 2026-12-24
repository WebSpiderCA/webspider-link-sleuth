import type { PageLoad } from "../types/browser";
import type { MirrorOptions, MirrorSkipReason } from "../types/mirror";
import type { StopReason } from "../types/report";
import type { CrawlReporter } from "./crawlProgress";
import type { CrawlScope } from "./crawlScope";
import type { CrawlSession } from "./crawlSession";
import type { DownloadStore } from "./downloadStore";
import type { RedirectRules, Refusal } from "./fileDownloader";
import type { FoundLinks } from "./foundLinks";
import type { FilePlace, ItemResult, MirrorItem, PlanFindings } from "./mirrorPlan";
import type { PageCapture } from "./pageCapture";
import type { LoadedFile } from "./pageRequests";
import type { Logger } from "../types/logger";
import type { RobotsDecision } from "../types/robots";
import type { Page } from "playwright-core";

import { judgeAnswer } from "./answerStatus";
import { StoreError } from "./downloadStore";
import { getErrorMessage } from "./errors";
import { FileDownloader } from "./fileDownloader";
import { findCssFileLinks, findPageLinks } from "./foundLinks";
import { MirrorPlan } from "./mirrorPlan";
import { MirrorRules } from "./mirrorRules";
import { MirrorSaver } from "./mirrorSaver";
import { capturePage } from "./pageCapture";
import { PageRequests } from "./pageRequests";
import { getUrlKey, isAssetUrl, parseHttpUrl } from "./url";
import { WorkQueue } from "./workQueue";

type SiteMirrorTools = {
	session: CrawlSession;
	scope: CrawlScope;
	store: DownloadStore;
	reporter: CrawlReporter;
	logger: Logger;
};

/** What a crawl saved and found, and how it ended. */
export type MirrorFindings = PlanFindings & { stopReason: StopReason | null; stopError: string | null };

/** Why a link isn't followed, although a page may use what is there. */
const LINK_ONLY_REASONS: ReadonlySet<MirrorSkipReason> = new Set(["robots.txt", "robots-unreachable", "no-parent"]);

/** What a visit to a page gave: the address that answered, and what was taken of it. */
type PageRead = { target: MirrorItem; capture: PageCapture };

/**
 * SiteMirror crawls a site and saves what it finds under temporary names: pages level by level as Chrome shows them,
 * and the files they use beside that. One is for one crawl.
 */
export class SiteMirror {
	private tools: SiteMirrorTools;
	private options: MirrorOptions;
	private rules: MirrorRules;
	private plan: MirrorPlan;
	private saver: MirrorSaver;
	/** Apart, so that a slow server for files elsewhere doesn't hold up the pages. */
	private pageQueue: WorkQueue;
	private fileQueue: WorkQueue;
	private stopError: string | null;

	/**
	 * Create the crawl of one mirror.
	 * @param tools What it works with
	 * @param options The mirror's settings
	 */
	public constructor(tools: SiteMirrorTools, options: MirrorOptions) {
		const { session, scope, store, reporter, logger } = tools;
		this.tools = tools;
		this.options = options;
		this.rules = new MirrorRules(scope, options);
		this.plan = new MirrorPlan({ scope, rules: this.rules, reporter }, options);
		const downloader = new FileDownloader(session.client, store);
		const onStyleSheet = (item: MirrorItem, css: string): void =>
			this.takeLinks(findCssFileLinks(css, item.url), item, () => item.charset);
		this.saver = new MirrorSaver({ plan: this.plan, store, downloader, logger, onStyleSheet });
		this.pageQueue = new WorkQueue(options.concurrency, session.signal);
		this.fileQueue = new WorkQueue(options.concurrency, session.signal);
		this.stopError = null;
	}

	/**
	 * Crawl the site.
	 * @return A promise that resolves to what was saved, also when the crawl was cancelled, or stopped because the browser
	 * is gone or the disk is full
	 */
	public async runCrawl(): Promise<MirrorFindings> {
		this.plan.addStarts();
		await this.processLevels();
		const isCancelled = this.tools.session.signal.aborted && this.stopError === null;
		return {
			...this.plan.getFindings(),
			stopReason: this.stopError === null ? (isCancelled ? "cancelled" : null) : "failed",
			stopError: this.stopError,
		};
	}

	/**
	 * Open all pages of one level before those of the next, so that a page's depth is its real distance.
	 * @return A promise that resolves when nothing is left to do
	 */
	private async processLevels(): Promise<void> {
		for (;;) {
			let items = this.plan.takeLevel();
			if (!items) {
				await this.fileQueue.waitUntilIdle();
				// What looked like a file can be another page.
				items = this.plan.takeLevel();
				if (!items) return;
			}
			for (const item of items) {
				this.pageQueue.add(
					() => this.savePage(item),
					(err) => this.handleFailure(item, err),
				);
			}
			await this.pageQueue.waitUntilIdle();
		}
	}

	/**
	 * Open a page, save it, and take over what it uses and links to.
	 * @param item The page's address
	 * @return A promise that resolves when that is done, and its files wait for their turn
	 */
	private async savePage(item: MirrorItem): Promise<void> {
		// Another address led to it meanwhile, and it was saved then.
		if (item.isOpened || this.isFull(item)) return;
		item.isOpened = true;
		const url = new URL(item.url);
		if (!(await this.checkRobots(item, url))) {
			// It can also be a file that a page uses.
			item.isOpened = false;
			if (item.isUsed) this.queueFile(item);
			return;
		}

		let requests: PageRequests | null = null;
		const visit = await this.tools.session.visitor.visit(
			url,
			(page, load) => this.readPage(item, page, load, requests),
			(page) => (requests = new PageRequests(page)),
		);
		const redirectRules = this.getRedirectRules(item);
		if (visit.load === null) {
			if (visit.isLost) this.plan.settle(item, { type: "failed", status: null, error: visit.error });
			else await this.saver.saveSource(item, { pageProblem: visit.error, redirectRules });
			this.warnUnread(item, visit.error);
			return;
		}
		const { load, content } = visit;
		const verdict = judgeAnswer({ ...load, error: null });
		if (verdict.error !== null) {
			const type = verdict.status === "blocked" ? "blocked" : "failed";
			this.saver.settleError(item, { type, error: verdict.error }, load);
			return;
		}
		if (!load.isHtml) {
			// Chrome has it in pieces, or not at all.
			await this.saver.saveSource(item, { redirectRules });
			return;
		}
		if (!content) return;
		const { target, capture } = content;
		if (capture.html === null) {
			await this.saver.saveSource(target, { pageProblem: capture.problem ?? "", redirectRules });
			if (!capture.content) this.warnUnread(target, capture.problem ?? "");
		} else {
			if (!(await this.saver.saveShown(target, load, capture.html, capture.content))) return;
			this.tools.reporter.addPageRead();
		}
		this.takePageLinks(target, capture);
	}

	/**
	 * Warn about a page that was saved although Chrome couldn't read it: a copy without what it leads to looks finished.
	 * @param item The page's address
	 * @param problem Why it wasn't read
	 */
	private warnUnread(item: MirrorItem, problem: string): void {
		if (item.result?.type !== "saved" && item.result?.type !== "moved") return;
		const missing = "The files it uses and the pages it links to may be missing from the copy";
		this.tools.logger.warn(`WARN: Chrome couldn't read ${item.url}: ${problem} ${missing}.`);
	}

	/**
	 * Look at a page that has loaded, and take what is needed of it before it closes.
	 * @param item The address that was opened
	 * @param page The page
	 * @param load How it was loaded
	 * @param requests What it asked for
	 * @return A promise that resolves to what was taken, or to null when it isn't a page to save now
	 */
	private async readPage(
		item: MirrorItem,
		page: Page,
		load: PageLoad,
		requests: PageRequests | null,
	): Promise<PageRead | null> {
		if (!load.isHtml || judgeAnswer({ ...load, error: null }).error !== null) return null;
		const target = await this.claimTarget(item, load);
		if (!target) return null;
		const { signal } = this.tools.session;
		const capture = await capturePage(page, load, { timeoutMs: this.options.timeoutMs, signal });
		for (const file of requests?.getFiles() ?? []) {
			const charset = getFileCharset(capture, file.url);
			await this.takeLoadedFile(file, requests!, { depth: target.depth, use: "used", isCss: file.isCss, charset });
		}
		return { target, capture };
	}

	/**
	 * Find out whether the page an address led to is one to save now.
	 * @param item The address that was opened
	 * @param load How it was loaded
	 * @return A promise that resolves to the address that answered, or to null when it isn't to be saved, or was already
	 */
	private async claimTarget(item: MirrorItem, load: PageLoad): Promise<MirrorItem | null> {
		if (load.finalUrl === item.url) return item;
		const url = new URL(item.url);
		const finalUrl = new URL(load.finalUrl);
		const isStart = this.tools.scope.isStart(url);
		const reason = this.getMoveProblem(url, finalUrl);
		if (reason) {
			const { logger } = this.tools;
			if (isStart) logger.warn(`WARN: ${item.url} leads to another site, which isn't saved: ${load.finalUrl}`);
			this.plan.settle(item, { type: "skipped", reason, detail: `It leads to ${load.finalUrl}` });
			return null;
		}
		const target = this.plan.getTarget(item, load.finalUrl);
		if (!target.isOpened) {
			const decision = await this.tools.session.visitor.checkRobots(finalUrl, isStart);
			if (!decision.isAllowed) {
				this.plan.settle(item, getRobotsResult(decision));
				if (!target.isOpened) this.plan.settle(target, getRobotsResult(decision));
				return null;
			}
		}
		this.plan.addRedirects(item, load.redirects, load.finalUrl);
		// Looked at after the wait: it may have had its own turn meanwhile.
		if (target.isOpened) return null;
		target.isOpened = true;
		return target;
	}

	/**
	 * Say why a page isn't saved from where its address leads. The rules don't hold for a start address, so not for where
	 * it leads either, as long as that is the same site.
	 * @param url The address
	 * @param finalUrl Where it leads
	 * @return The reason, or null when it may be saved
	 */
	private getMoveProblem(url: URL, finalUrl: URL): MirrorSkipReason | null {
		if (this.tools.scope.isStart(url)) return this.rules.followStart(url, finalUrl) ? null : "external";
		return this.rules.getSkipReason(finalUrl, "linked");
	}

	/** Say why a file isn't saved from where its address leads, or null. Another site is fine, such as a storage service. */
	private getFileMoveProblem(item: MirrorItem, finalUrl: URL): MirrorSkipReason | null {
		if (this.tools.scope.isStart(new URL(item.url))) return null;
		const reason = this.rules.getSkipReason(finalUrl, item.isUsed ? "used" : "linked");
		return reason === "external" ? this.rules.getSkipReason(finalUrl, "used") : reason;
	}

	/** Get the rules for where an address may lead when this program asks for it: those for the address itself. */
	private getRedirectRules(item: MirrorItem): RedirectRules {
		const { scope, session } = this.tools;
		const url = new URL(item.url);
		const getDetail = (target: URL): string => `It leads to ${getUrlKey(target)}`;
		return {
			checkStep: async (target) => {
				if (item.isUsed && !item.isOpened) return null;
				const decision = await session.visitor.checkRobots(target, scope.isStart(url));
				if (decision.isAllowed) return null;
				const { reason, detail } = getRobotsRefusal(decision);
				return { reason, detail: [getDetail(target), detail].filter(Boolean).join(": ") };
			},
			checkEnd: (target, isPage) => {
				const isOpenedPage = isPage && item.isOpened;
				const reason = isOpenedPage ? this.getMoveProblem(url, target) : this.getFileMoveProblem(item, target);
				return reason && { reason, detail: getDetail(target) };
			},
		};
	}

	/**
	 * Take a file that a page loaded by itself: Chrome's copy when that is surely whole, or else a download later.
	 * @param file The file
	 * @param requests What the page asked for
	 * @param place How it was found
	 * @return A promise that resolves when the page may close
	 */
	private async takeLoadedFile(file: LoadedFile, requests: PageRequests, place: FilePlace): Promise<void> {
		const { session } = this.tools;
		const item = this.plan.addFile(file.url, place);
		if (!item || isTaken(item) || this.isFull(item)) return;
		// At once: another page can have the same file.
		item.isRequested = true;
		const copy = await requests.getCopy(file, this.options.timeoutMs, session.signal);
		if (copy) {
			const { finalUrl } = copy;
			const reason = finalUrl === item.url ? null : this.getFileMoveProblem(item, new URL(finalUrl));
			if (reason) this.plan.settle(item, { type: "skipped", reason, detail: `It leads to ${finalUrl}` });
			else await this.saver.saveCopy(item, copy);
			return;
		}
		item.isRequested = false;
		this.queueFile(item);
	}

	/**
	 * Let a file be downloaded when it is its turn.
	 * @param item The file
	 */
	private queueFile(item: MirrorItem): void {
		// What was refused as a link can still be a file that a page uses.
		if (isTaken(item) || (item.result && !item.isUsed)) return;
		this.fileQueue.add(
			() => this.saveFile(item),
			(err) => this.handleFailure(item, err),
		);
	}

	/**
	 * Download a file.
	 * @param item Its address
	 * @return A promise that resolves when its result is known, and the files it uses wait for their turn
	 */
	private async saveFile(item: MirrorItem): Promise<void> {
		if (isTaken(item) || this.isFull(item)) return;
		item.isRequested = true;
		const { isUsed } = item;
		// What a page uses is part of that page, as for a browser. What it only links to is another address to visit.
		if (isUsed || (await this.checkRobots(item, new URL(item.url)))) {
			const redirectRules = this.getRedirectRules(item);
			if (!(await this.saver.saveSource(item, { isPageWanted: !item.isUsed, redirectRules }))) {
				this.plan.openAsPage(item);
				return;
			}
		}
		if (isUsed || item.result?.type !== "skipped" || !LINK_ONLY_REASONS.has(item.result.reason)) return;
		item.isRequested = false;
		// A page that uses it was read meanwhile.
		if (item.isUsed) this.queueFile(item);
	}

	/**
	 * Take over what a page uses and links to.
	 * @param page The page
	 * @param capture What was taken of it
	 */
	private takePageLinks(page: MirrorItem, capture: PageCapture): void {
		if (capture.nextUrl) this.plan.addPage(capture.nextUrl, page.depth + 1);
		if (!capture.content) return;
		const isOwnUrl = (url: URL): boolean => this.options.spanHosts || this.tools.scope.isOwnUrl(url);
		const found = findPageLinks(capture.content, page.url, isOwnUrl);
		this.takeLinks(found, page, (url) => getFileCharset(capture, url));
	}

	/**
	 * Take over links.
	 * @param found The links of a page or style sheet, and those of the frames in it
	 * @param source The page or style sheet
	 * @param getCharset Gets the character set a file is read in when it has none of its own
	 */
	private takeLinks({ links }: FoundLinks, source: MirrorItem, getCharset: (url: URL) => string | undefined): void {
		const { url: sourceUrl, depth } = source;
		for (const { url, kind, from, isCss } of links) {
			// A frame with an address is a page of its own, and so are its links.
			if (from !== sourceUrl || !parseHttpUrl(url.href) || getUrlKey(url) === sourceUrl) continue;
			if (kind === "frame") {
				this.plan.addPage(url, depth);
			} else if (kind === "link" && !isAssetUrl(url)) {
				this.plan.addPage(url, depth + 1);
			} else {
				const use = kind === "link" ? "linked" : "used";
				const item = this.plan.addFile(url, { depth, use, isCss, charset: getCharset(url) });
				if (item) this.queueFile(item);
			}
		}
	}

	/**
	 * Ask robots.txt whether an address may be requested, and record it when it may not.
	 * @param item The address
	 * @param url The same
	 * @return A promise that resolves to true when it may
	 */
	private async checkRobots(item: MirrorItem, url: URL): Promise<boolean> {
		const decision = await this.tools.session.visitor.checkRobots(url, this.tools.scope.isStart(url));
		if (!decision.isAllowed) this.plan.settle(item, getRobotsResult(decision));
		return decision.isAllowed;
	}

	/** Check whether the mirror has reached its size limit, and record that an address is left out for it. */
	private isFull(item: MirrorItem): boolean {
		if (!this.tools.store.isFull()) return false;
		this.plan.settle(item, { type: "skipped", reason: "max-total-size" });
		return true;
	}

	/**
	 * Handle a failure that isn't the site's: a cancel, a browser that is gone, a full disk, or a mistake in this program.
	 * @param item What was being saved
	 * @param err The error
	 */
	private handleFailure(item: MirrorItem, err: unknown): void {
		const { session, logger } = this.tools;
		if (session.signal.aborted) return;
		const message = getErrorMessage(err);
		if (err instanceof StoreError) {
			this.stopError = message;
			logger.error(`ERROR: ${message} The mirror ends here.`);
		} else if (!session.isBrowserRunning()) {
			this.stopError = "The browser stopped unexpectedly";
			logger.error(`ERROR: ${this.stopError}. The mirror ends here: ${message}`);
		}
		if (this.stopError !== null) {
			session.stop(new Error(this.stopError));
			return;
		}
		logger.error(`ERROR: ${item.url} couldn't be saved: ${message}`);
		this.plan.settle(item, { type: "failed", status: null, error: message });
	}
}

/** Get the character set in which a page reads a script or style sheet that has none of its own. */
function getFileCharset({ charsets }: PageCapture, url: URL): string | undefined {
	return charsets?.scripts.get(getUrlKey(url)) ?? charsets?.page;
}

/** Check whether a file needs no download: it is saved, or being saved, or opened as a page. */
function isTaken({ isRequested, isOpened, result }: MirrorItem): boolean {
	return isRequested || isOpened || result?.type === "saved";
}

/** Turn a refusal by robots.txt into a reason. */
function getRobotsRefusal(decision: Extract<RobotsDecision, { isAllowed: false }>): Refusal {
	return decision.reason === "unreachable"
		? { reason: "robots-unreachable", detail: decision.error }
		: { reason: "robots.txt" };
}

/** Turn a refusal by robots.txt into a result. */
function getRobotsResult(decision: Extract<RobotsDecision, { isAllowed: false }>): ItemResult {
	return { type: "skipped", ...getRobotsRefusal(decision) };
}

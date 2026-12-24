import type { Answer, CheckOptions } from "../types/crawl";
import type { Logger } from "../types/logger";
import type { CheckMethod, SkipReason, UrlKind } from "../types/report";
import type { AnchorChecker } from "./anchorChecker";
import type { CheckResult } from "./checkResults";
import type { CrawlReporter } from "./crawlProgress";
import type { CrawlScope } from "./crawlScope";
import type { FoundLink, FoundLinks } from "./foundLinks";
import type { FoundPlace, LinkEntry, LinkRecords } from "./linkRecords";

import { judgeAnswer } from "./answerStatus";
import { describeUrl } from "./checkReport";
import { getAnswerResult, getRedirectResult, isHtmlAnswer, makeResult } from "./checkResults";
import { isHtmlType } from "./contentTypes";
import { formatQuantity } from "./format";
import { getUrlKey, isAssetUrl } from "./url";

/** The `tag` of an address another one leads to. */
const REDIRECT_TAG = "redirect";
/** The scheme of mail links. */
const MAIL_PROTOCOL = "mailto:";

/** What a plan works with. */
type CrawlPlanTools = {
	scope: CrawlScope;
	records: LinkRecords;
	anchors: AnchorChecker;
	reporter: CrawlReporter;
	logger: Logger;
	/** Starts the check of an address that isn't opened. It must return before the check begins. */
	startCheck: (entry: LinkEntry) => void;
};

type CrawlPlanOptions = Pick<CheckOptions, "depth" | "maxUrls" | "noExternal" | "checkAnchors">;

/**
 * CrawlPlan knows every address a check has found, and decides what happens to it: open it as a page, check it without
 * opening it, or skip it. It also gives each its result.
 */
export class CrawlPlan {
	private tools: CrawlPlanTools;
	private options: CrawlPlanOptions;
	/** The pages to open, by their clicks from a start address. */
	private levels: Map<number, LinkEntry[]>;

	/**
	 * Create the plan for one crawl.
	 * @param tools What it works with
	 * @param options The settings that decide what is checked
	 */
	public constructor(tools: CrawlPlanTools, options: CrawlPlanOptions) {
		this.tools = tools;
		this.options = options;
		this.levels = new Map<number, LinkEntry[]>();
	}

	/** Let the start addresses be opened. */
	public addStarts(): void {
		for (const url of this.tools.scope.getStartUrls()) {
			const entry = this.addEntry(getUrlKey(url), { kind: "page", depth: 0, isLink: true, referrer: null });
			if (entry) this.queuePage(entry);
		}
	}

	/**
	 * Take the pages that are to be opened next: the nearest ones to a start address.
	 * @return The pages, or null when there are none for now
	 */
	public takeLevel(): LinkEntry[] | null {
		if (this.levels.size === 0) return null;
		const depth = Math.min(...this.levels.keys());
		const entries = this.levels.get(depth) ?? [];
		this.levels.delete(depth);
		return entries;
	}

	/**
	 * Take over what a page or style sheet links to.
	 * @param found The links
	 * @param depth Their clicks from a start address
	 */
	public addLinks({ links, invalid, ignoredSchemes }: FoundLinks, depth: number): void {
		for (const link of invalid) this.tools.records.addInvalid(link);
		for (const scheme of ignoredSchemes) this.tools.records.addIgnored(scheme);
		for (const link of links) this.addLink(link, depth);
	}

	/**
	 * Take over one link.
	 * @param link The link
	 * @param depth Its clicks from a start address
	 */
	public addLink({ url, kind, from, text, tag, isCss }: FoundLink, depth: number): void {
		const referrer = { from, text, tag };
		if (url.protocol === MAIL_PROTOCOL) {
			// The key of a web address would do the same, but only for those.
			const mailUrl = new URL(url);
			// Only an address that is written wrong, "mailto://user:password@host", can have one.
			mailUrl.password = "";
			const [address] = mailUrl.href.split("#", 1);
			const mail = this.addEntry(address, { kind: "mailto", depth, isLink: false, referrer });
			if (mail && !mail.isCheckQueued) this.queueCheck(mail);
			return;
		}
		const isLink = kind !== "asset";
		const isOwn = this.tools.scope.isOwnUrl(url);
		const key = getUrlKey(url);
		const isSamePage = key === from;
		const place = { kind: this.getKind(url, isLink), depth, isLink, referrer };
		const entry = isSamePage ? null : this.addEntry(key, place);
		// A page there was no room for is never read, so its parts can't be looked up.
		const isLookedUp = isSamePage || entry !== null;
		if (isLink && isOwn && isLookedUp && this.options.checkAnchors) this.tools.anchors.addLink(from, url, text);
		if (!entry) return;
		if (isCss) entry.isCss = true;
		this.planCheck(entry);
	}

	/**
	 * Add the address that another one leads to. It is no further from the start.
	 * @param entry The address that leads there
	 * @param key Where it leads, as its key
	 * @return The entry, or null when there is no room for it
	 */
	public addTarget({ record, linkDepth }: LinkEntry, key: string): LinkEntry | null {
		const isLink = linkDepth !== null;
		return this.addEntry(key, {
			kind: this.getKind(new URL(key), isLink),
			depth: linkDepth ?? record.depth ?? 0,
			isLink,
			referrer: { from: record.url, text: "", tag: REDIRECT_TAG },
		});
	}

	/**
	 * Add an address to the records, and count it when it is new.
	 * @param key The address, as its key
	 * @param place Where it was found
	 * @return The entry, or null when there is no room for it
	 */
	private addEntry(key: string, place: FoundPlace): LinkEntry | null {
		const { reporter, logger } = this.tools;
		const count = this.tools.records.getCount();
		const wasFull = this.tools.records.hasLeftOut();
		const entry = this.tools.records.add(key, place);
		if (this.tools.records.getCount() > count) reporter.addFound();
		if (!wasFull && this.tools.records.hasLeftOut()) {
			const limit = formatQuantity(this.options.maxUrls, "address", "addresses");
			logger.warn(`WARN: There are more than ${limit} (--max-urls). The rest is left out.`);
		}
		return entry;
	}

	/**
	 * Record what came of an address, and of the one it led to.
	 * @param entry The address
	 * @param answer Its answer
	 * @param method How it was asked for
	 * @param refusal The result when it is a page that robots.txt doesn't let us open, or null
	 */
	public settleAnswer(entry: LinkEntry, answer: Answer, method: CheckMethod, refusal: CheckResult | null = null): void {
		if (answer.finalUrl === entry.record.url) {
			this.settleFinal(entry, answer, method, refusal);
			// Redirects that never end can end here again.
			if (answer.error !== null) entry.record.redirects = answer.redirects;
			return;
		}
		this.settle(entry, getRedirectResult(answer, method));
		const target = this.addTarget(entry, answer.finalUrl);
		// One that is in a queue gets its own answer.
		if (!target || target.isSettled || target.isPageQueued || target.isCheckQueued) return;
		const reason = this.getSkipReason(new URL(target.record.url));
		if (reason) this.settle(target, makeResult({ status: "skipped", reason }));
		else this.settleFinal(target, answer, method, refusal);
	}

	/**
	 * Record what the address that answered is. One that turns out to be a page of the site is opened first.
	 * @param entry The address
	 * @param answer Its answer
	 * @param method How it was asked for
	 * @param refusal The result when robots.txt doesn't let us open it, or null
	 */
	private settleFinal(entry: LinkEntry, answer: Answer, method: CheckMethod, refusal: CheckResult | null): void {
		const result = getAnswerResult(answer, method);
		const isOwn = this.tools.scope.isOwnUrl(new URL(entry.record.url));
		// One that was opened and isn't read is a file to download, whatever its type says.
		if (method === "request" && isOwn && entry.linkDepth !== null && isPageAnswer(entry, answer)) {
			if (refusal) {
				this.settle(entry, refusal);
				return;
			}
			if (!entry.isPageQueued && this.isWithinDepth(entry)) {
				this.queuePage(entry);
				return;
			}
			Object.assign(result, { kind: "page", crawl: "past-depth" });
		} else if (isOwn && result.status === "ok" && result.contentType) {
			result.kind = "asset";
		}
		this.settle(entry, result);
	}

	/**
	 * Give an address its result.
	 * @param entry The address
	 * @param result The result. It replaces an earlier one
	 */
	public settle(entry: LinkEntry, result: CheckResult): void {
		const { reporter, logger } = this.tools;
		const { record } = entry;
		if (entry.isSettled) reporter.takeBackResult(record.status);
		Object.assign(record, result);
		entry.isSettled = true;
		const { url, status, kind, httpStatus } = record;
		const problem = describeUrl({ ...record, brokenAnchors: 0 });
		logger.debug(`[${status}] ${httpStatus ?? "-"} ${url}${problem && ` (${problem})`}`);
		reporter.addResult({ url, status, kind, httpStatus, problem });
		if (this.needsCssReading(entry)) this.queueCheck(entry);
	}

	/**
	 * Check whether an address has its result but not its links: something uses it as a style sheet, and that wasn't known
	 * when it was checked.
	 * @param entry The address
	 * @return True when it must be asked for again
	 */
	public needsCssReading({ record, isSettled, isCss, isCssRead }: LinkEntry): boolean {
		const isWorking = record.status === "ok" || record.status === "redirect";
		return isSettled && isCss && !isCssRead && isWorking && !isHtmlType(record.contentType);
	}

	/**
	 * Decide what to do with an address, unless that is decided already: skip it, open it, or check it.
	 * @param entry The address
	 */
	private planCheck(entry: LinkEntry): void {
		if (this.needsCssReading(entry)) this.queueCheck(entry);
		if (entry.isPageQueued) return;
		const { record, isSettled } = entry;
		const url = new URL(record.url);
		const reason = this.getSkipReason(url);
		if (reason) {
			if (!isSettled) this.settle(entry, makeResult({ status: "skipped", reason }));
			return;
		}
		// One that was checked as a file or past the depth, and is now found as a page within it, is opened after all.
		const isUnread = record.status === "ok" && (record.crawl === null || record.crawl === "past-depth");
		const isPageType = isHtmlType(record.contentType) || (record.kind === "page" && !record.contentType);
		const isPage = isSettled ? isUnread && isPageType : !isAssetUrl(url);
		if (isPage && this.isWithinDepth(entry)) this.queuePage(entry);
		else if (!entry.isCheckQueued && !isSettled) this.queueCheck(entry);
	}

	/** Let a page wait for its level. */
	private queuePage(entry: LinkEntry): void {
		const depth = entry.linkDepth ?? 0;
		const level = this.levels.get(depth) ?? [];
		entry.isPageQueued = true;
		level.push(entry);
		this.levels.set(depth, level);
	}

	/** Let an address be checked without opening it. */
	private queueCheck(entry: LinkEntry): void {
		entry.isCheckQueued = true;
		this.tools.startCheck(entry);
	}

	/** Get what an address is, as far as it can tell. */
	private getKind(url: URL, isLink: boolean): UrlKind {
		if (!this.tools.scope.isOwnUrl(url)) return "external";
		return isLink && !isAssetUrl(url) ? "page" : "asset";
	}

	/** Get why the user's settings leave an address out, or null when they don't. */
	public getSkipReason(url: URL): SkipReason | null {
		const { scope } = this.tools;
		if (scope.isExcluded(url)) return "excluded";
		return this.options.noExternal && !scope.isOwnUrl(url) ? "external" : null;
	}

	/** Check whether an address is a page of the site near enough to be opened. */
	private isWithinDepth({ record, linkDepth }: LinkEntry): boolean {
		const isOwn = this.tools.scope.isOwnUrl(new URL(record.url));
		return isOwn && linkDepth !== null && linkDepth <= (this.options.depth ?? Infinity);
	}
}

/**
 * Check whether an answer is that of a page. One that doesn't say what it is counts as one when its address looks like a
 * page: Chrome finds out.
 * @param entry The address that answered
 * @param answer Its answer
 * @return True when Chrome should open it
 */
export function isPageAnswer({ record }: LinkEntry, answer: Answer): boolean {
	return isHtmlAnswer(answer) || (record.kind === "page" && !answer.contentType && judgeAnswer(answer).status === "ok");
}

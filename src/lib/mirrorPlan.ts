import type { RedirectHop } from "../types/browser";
import type { UrlStatus } from "../types/report";
import type { MirrorEntry, MirrorError, MirrorOptions, MirrorSkipReason, MirrorSkipped } from "../types/mirror";
import type { CrawlReporter } from "./crawlProgress";
import type { CrawlScope } from "./crawlScope";
import type { StoredFile } from "./downloadStore";
import type { AddressUse, MirrorRules } from "./mirrorRules";

import { isHtmlType } from "./contentTypes";
import { MAX_SKIPPED } from "./mirrorManifest";
import { describeSkipReason } from "./mirrorRules";
import { getUrlKey } from "./url";

/** A download, and what is known about it. */
export type SavedContent = {
	file: StoredFile;
	/** The `Content-Type` header, parameters included. */
	contentType: string;
	/** "shown": a page's HTML as Chrome shows it, in UTF-8. "sent": the bytes the site sent. */
	form: "shown" | "sent";
	/** The answer's HTTP status. */
	status: number;
	title: string;
	/** Whether it is the page an address led to that was opened. The page itself can still get a turn in Chrome. */
	isPage?: boolean;
	/** What a person should know about it. */
	note?: string;
};

/** What came of an address. "moved": it redirects to another one, which has the result. */
export type ItemResult =
	| { type: "saved"; content: SavedContent }
	| { type: "moved" }
	| { type: MirrorError["result"]; status: number | null; error: string; finalUrl?: string }
	| { type: "skipped"; reason: MirrorSkipReason; detail?: string };

/** An address the mirror takes. */
export type MirrorItem = {
	readonly url: string;
	/** Clicks from a start address to the page, or to the first page that uses the file. */
	depth: number;
	/** Whether a page uses it itself. Otherwise pages only link to it. */
	isUsed: boolean;
	/** Whether a page uses it as a style sheet. */
	isCss: boolean;
	/** The character set of the first page that uses it: a script or style sheet without one of its own is read in it. */
	charset: string | undefined;
	/** Whether it waits to be opened as a page, or was. */
	isPageQueued: boolean;
	/** Whether it is opened as a page, or was. */
	isOpened: boolean;
	/** Whether it is downloaded as a file, or was. */
	isRequested: boolean;
	result: ItemResult | null;
};

/** How a file was found. */
export type FilePlace = { depth: number; use: AddressUse; isCss: boolean; charset?: string };

type PlanTools = { scope: CrawlScope; rules: MirrorRules; reporter: CrawlReporter };
type PlanOptions = Pick<MirrorOptions, "depth" | "maxUrls">;

/** Everything a crawl found. */
export type PlanFindings = {
	saved: Array<{ item: MirrorItem; content: SavedContent }>;
	/** Where each address that redirected led, by their keys. */
	redirects: ReadonlyMap<string, string>;
	errors: MirrorError[];
	skipped: MirrorSkipped[];
	hasMoreSkipped: boolean;
	/** Whether `--max-urls` left something out. */
	isTruncated: boolean;
};

/** How the results are called in the crawl's events. */
const EVENT_STATUSES: Readonly<Record<ItemResult["type"], UrlStatus>> = {
	saved: "ok",
	moved: "redirect",
	failed: "broken",
	blocked: "blocked",
	skipped: "skipped",
};

/**
 * MirrorPlan knows every address a mirror has found: which ones it takes, which pages come next, and what came of each.
 */
export class MirrorPlan {
	private tools: PlanTools;
	private options: PlanOptions;
	private items: Map<string, MirrorItem>;
	/** How many of them were found only because another one leads there. `--max-urls` counts that one already. */
	private targetCount: number;
	private skipped: Map<string, MirrorSkipped>;
	private redirects: Map<string, string>;
	/** The pages to open, by their clicks from a start address. */
	private levels: Map<number, MirrorItem[]>;
	private hasMoreSkipped: boolean;
	private isTruncated: boolean;

	/**
	 * Create the plan for one mirror.
	 * @param tools What it works with
	 * @param options The limits
	 */
	public constructor(tools: PlanTools, options: PlanOptions) {
		this.tools = tools;
		this.options = options;
		this.items = new Map<string, MirrorItem>();
		this.targetCount = 0;
		this.skipped = new Map<string, MirrorSkipped>();
		this.redirects = new Map<string, string>();
		this.levels = new Map<number, MirrorItem[]>();
		this.hasMoreSkipped = false;
		this.isTruncated = false;
	}

	/** Let the start addresses be opened. */
	public addStarts(): void {
		for (const url of this.tools.scope.getStartUrls()) this.queuePage(this.getItem(getUrlKey(url), 0));
	}

	/**
	 * Take the pages that are to be opened next: the nearest ones to a start address.
	 * @return The pages, or null when there are none for now
	 */
	public takeLevel(): MirrorItem[] | null {
		if (this.levels.size === 0) return null;
		const depth = Math.min(...this.levels.keys());
		const items = this.levels.get(depth) ?? [];
		this.levels.delete(depth);
		return items;
	}

	/**
	 * Add a page that another one links to, or shows in a frame.
	 * @param url Its address
	 * @param depth Its clicks from a start address
	 */
	public addPage(url: URL, depth: number): void {
		const key = getUrlKey(url);
		const known = this.items.get(key);
		if (known && (known.isPageQueued || (known.result?.type === "saved" && !isSavedHtml(known.result)))) return;
		const reason = this.tools.rules.getSkipReason(url, "linked");
		if (reason) return this.skip(key, reason, "page");
		if (this.options.depth !== null && depth > this.options.depth) return this.skip(key, "depth", "page");
		const item = known ?? this.addItem(key, depth, "page");
		if (!item) return;
		item.depth = depth;
		this.queuePage(item);
	}

	/**
	 * Add a file that a page uses or links to. The caller downloads it.
	 * @param url Its address
	 * @param place How it was found
	 * @return The file, or null when it isn't taken
	 */
	public addFile(url: URL, { depth, use, isCss, charset }: FilePlace): MirrorItem | null {
		const key = getUrlKey(url);
		const reason = this.tools.rules.getSkipReason(url, use);
		if (reason) {
			this.skip(key, reason, "asset");
			return null;
		}
		const item = this.items.get(key) ?? this.addItem(key, depth, "asset");
		if (!item) return null;
		if (use === "used") item.isUsed = true;
		if (isCss) item.isCss = true;
		item.charset ??= charset;
		return item;
	}

	/**
	 * Let an address be opened as a page after all: it looked like a file. A page is one click further than the page that
	 * links to it.
	 * @param item The address
	 */
	public openAsPage(item: MirrorItem): void {
		if (item.isPageQueued) return;
		const depth = item.depth + 1;
		if (this.options.depth !== null && depth > this.options.depth) {
			this.settle(item, { type: "skipped", reason: "depth" });
			return;
		}
		item.depth = depth;
		this.queuePage(item);
	}

	/**
	 * Get the address that another one leads to. The two count as one address, so there is always room for it.
	 * @param item The address that was asked for
	 * @param finalUrl The key of the address that answered
	 * @return Its item: the same one when nothing moved
	 */
	public getTarget(item: MirrorItem, finalUrl: string): MirrorItem {
		if (finalUrl === item.url) return item;
		if (!this.items.has(finalUrl)) this.targetCount++;
		const target = this.getItem(finalUrl, item.depth);
		target.depth = Math.min(target.depth, item.depth);
		target.isUsed ||= item.isUsed;
		target.isCss ||= item.isCss;
		target.charset ??= item.charset;
		return target;
	}

	/**
	 * Record that an address redirects.
	 * @param item The address that was asked for
	 * @param hops The steps on the way, that address first
	 * @param finalUrl The key of the address that answered
	 */
	public addRedirects(item: MirrorItem, hops: readonly RedirectHop[], finalUrl: string): void {
		if (finalUrl === item.url) return;
		for (const url of [item.url, ...hops.map((hop) => hop.url)]) {
			if (url !== finalUrl) this.redirects.set(url, finalUrl);
		}
		this.settle(item, { type: "moved" });
	}

	/**
	 * Record what came of an address.
	 * @param item The address
	 * @param result The result
	 * @return A file that isn't needed any more, or null. A page as Chrome shows it takes the place of the same page as the
	 * site sent it; otherwise the first file stays
	 */
	public settle(item: MirrorItem, result: ItemResult): StoredFile | null {
		const { reporter } = this.tools;
		const old = item.result;
		if (old?.type === "saved") {
			if (result.type !== "saved") return null;
			const isBetter = result.content.form === "shown" && old.content.form !== "shown";
			// That it is a page, and why it is the site's version, holds for the file that stays.
			const { isPage, note } = result.content;
			if (isPage && old.content.form === "sent") Object.assign(old.content, { isPage, note });
			if (!isBetter) return result.content.file;
			item.result = result;
			return old.content.file;
		}
		if (old) reporter.takeBackResult(EVENT_STATUSES[old.type]);
		item.result = result;
		reporter.addResult({
			url: item.url,
			status: EVENT_STATUSES[result.type],
			kind: item.isOpened || (result.type === "saved" && result.content.isPage) ? "page" : "asset",
			httpStatus: getHttpStatus(result),
			problem: describeResult(result),
		});
		return null;
	}

	/**
	 * Get everything that was found.
	 * @return The findings. What has no result yet counts as skipped, because the mirror ended first
	 */
	public getFindings(): PlanFindings {
		const saved: PlanFindings["saved"] = [];
		const errors: MirrorError[] = [];
		const skipped = [...this.skipped.values()];
		for (const item of this.items.values()) {
			const { url, result } = item;
			if (result === null) skipped.push({ url, reason: "stopped" });
			else if (result.type === "saved") saved.push({ item, content: result.content });
			else if (result.type === "skipped") skipped.push({ url, reason: result.reason, detail: result.detail });
			else if (result.type !== "moved") {
				const { type, status, error, finalUrl } = result;
				errors.push({ url, finalUrl, result: type, status, error });
			}
		}
		const { redirects, hasMoreSkipped, isTruncated } = this;
		return { saved, redirects, errors, skipped, hasMoreSkipped, isTruncated };
	}

	/** Let a page be opened when its level comes. */
	private queuePage(item: MirrorItem): void {
		item.isPageQueued = true;
		const level = this.levels.get(item.depth);
		if (level) level.push(item);
		else this.levels.set(item.depth, [item]);
	}

	/**
	 * Add a new address, when there is room.
	 * @param key The address, as its key
	 * @param depth Its clicks from a start address
	 * @param kind What it is, as far as is known
	 * @return The item, or null when `--max-urls` is reached
	 */
	private addItem(key: string, depth: number, kind: MirrorEntry["kind"]): MirrorItem | null {
		if (this.items.size - this.targetCount >= this.options.maxUrls) {
			this.isTruncated = true;
			this.skip(key, "max-urls", kind);
			return null;
		}
		return this.getItem(key, depth);
	}

	/** Get an address's item, made when there is none. */
	private getItem(key: string, depth: number): MirrorItem {
		let item = this.items.get(key);
		if (item) return item;
		item = {
			url: key,
			depth,
			isUsed: false,
			isCss: false,
			charset: undefined,
			isPageQueued: false,
			isOpened: false,
			isRequested: false,
			result: null,
		};
		this.items.set(key, item);
		// It was left out as a page to go to, and is now a file a page uses.
		if (this.skipped.delete(key)) this.tools.reporter.takeBackResult("skipped");
		else this.tools.reporter.addFound();
		return item;
	}

	/**
	 * Note that an address is left out, unless it is taken for another reason.
	 * @param key The address, as its key
	 * @param reason Why
	 * @param kind What it is, as far as is known
	 */
	private skip(key: string, reason: MirrorSkipReason, kind: MirrorEntry["kind"]): void {
		if (this.items.has(key) || this.skipped.has(key)) return;
		if (this.skipped.size >= MAX_SKIPPED) {
			this.hasMoreSkipped = true;
			return;
		}
		this.skipped.set(key, { url: key, reason });
		const { reporter } = this.tools;
		reporter.addFound();
		const problem = describeSkipReason(reason);
		reporter.addResult({ url: key, status: "skipped", kind, httpStatus: null, problem });
	}
}

/** Check whether a saved file is a page, so that it can still be opened as one for its links. */
function isSavedHtml({ content }: Extract<ItemResult, { type: "saved" }>): boolean {
	return isHtmlType(content.contentType);
}

/** Get the HTTP status of a result, or null when it has none. */
function getHttpStatus(result: ItemResult): number | null {
	if (result.type === "saved") return result.content.status;
	return "status" in result ? result.status : null;
}

/** Say what is wrong with a result, or "" when nothing is. */
function describeResult(result: ItemResult): string {
	if (result.type === "saved") return result.content.note ?? "";
	if (result.type === "skipped") return result.detail ?? describeSkipReason(result.reason);
	return result.type === "moved" ? "" : result.error;
}

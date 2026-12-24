import type { ExtractedPage, PageLoad } from "../types/browser";
import type { CrawlState } from "../types/report";
import type { Page } from "playwright-core";

import { getErrorMessage } from "./errors";
import { extractPage } from "./pageExtractor";
import { getUrlKey, parseHttpUrl } from "./url";

/** Why a page's links are missing, or some of them. */
const CUT_OFF_TEXT =
	"The page starts a download, or goes nowhere, before it has loaded: Chrome shows only its first part";
const MOVED_TEXT = "The page sent the browser on while it was read";

type PageReadingOptions = {
	timeoutMs: number;
	/** Says which addresses belong to the site: frames of others may stay unread. */
	isOwnUrl: (url: URL) => boolean;
	/** Cancels the crawl. */
	signal?: AbortSignal;
};

/** What was read of a page. */
export type PageReading = {
	/** Null when nothing could be read. */
	content: ExtractedPage | null;
	/** Whether the page's own document was read to its end, so that a part that isn't there is really missing. */
	isWhole: boolean;
	crawl: Exclude<CrawlState, "past-depth">;
	/** Why the content is missing, or a part of it. Null when all is there. */
	crawlError: string | null;
	/** The address the page sent the browser on to while it was read, or null. */
	nextUrl: URL | null;
};

/**
 * Read a loaded page for its links, and make sure that they are that page's and none are missing without a word.
 * @param page The page, which shows HTML
 * @param load How it was loaded
 * @param options The time limit, whose frames matter, and what cancels the crawl
 * @return A promise that resolves to what was read. It rejects only when the crawl is cancelled
 */
export async function readPage(page: Page, load: PageLoad, options: PageReadingOptions): Promise<PageReading> {
	const { timeoutMs, isOwnUrl, signal } = options;
	let content: ExtractedPage | null = null;
	let crawlError: string | null = null;
	try {
		content = await extractPage(page, { timeoutMs, signal });
	} catch (err) {
		signal?.throwIfAborted();
		crawlError = getErrorMessage(err);
	}

	if (!load.isShown()) {
		// The content may be the next page's. A page that only changed its address in the bar isn't told from that one.
		const contentUrl = content && parseHttpUrl(content.url);
		if (!contentUrl || getUrlKey(contentUrl) !== load.finalUrl) content = null;
		const nextUrl = parseHttpUrl(page.url());
		const crawl = content ? "partial" : "failed";
		return { content, isWhole: false, crawl, crawlError: MOVED_TEXT, nextUrl };
	}
	if (!content) return { content, isWhole: false, crawl: "failed", crawlError, nextUrl: null };
	if (load.isCutOff) return { content, isWhole: false, crawl: "partial", crawlError: CUT_OFF_TEXT, nextUrl: null };

	// A frame that never loaded has no web address here. Its own address is among the page's links, and checked as one.
	const frame = content.unreadableFrames.find(({ url }) => {
		const frameUrl = parseHttpUrl(url);
		return frameUrl !== null && isOwnUrl(frameUrl);
	});
	const frameError = frame ? `Frame ${frame.url}: ${frame.error}` : null;
	return { content, isWhole: true, crawl: frame ? "partial" : "done", crawlError: frameError, nextUrl: null };
}

import type { ExtractedPage, PageLoad } from "../types/browser";
import type { Page } from "playwright-core";

import { waitWithTimeout } from "./cancel";
import { getErrorMessage } from "./errors";
import { extractPage } from "./pageExtractor";
import { getUrlKey, parseHttpUrl } from "./url";

/** Why Chrome's copy of a page isn't the whole page. */
const CUT_OFF_TEXT = "it starts a download, or goes nowhere, before it has loaded";
const MOVED_TEXT = "it sent the browser on while it was read";
const BUSY_TEXT = "it is too busy to be read";

type PageCaptureOptions = {
	/** The longest wait for each step, in milliseconds. */
	timeoutMs: number;
	/** Cancels the crawl. */
	signal?: AbortSignal;
};

/** The character sets that a page's scripts and style sheets are read in, when they have none of their own. */
type PageCharsets = {
	/** The page's own. */
	page: string;
	/** The one in a script's `charset` attribute, by the script's key. */
	scripts: ReadonlyMap<string, string>;
};

/** What was taken of a page. */
export type PageCapture = {
	/** Its HTML as Chrome shows it, or null when that isn't the whole page. */
	html: string | null;
	/** Why there is no HTML, to follow "Chrome doesn't show all of it:". */
	problem: string | null;
	/** What it holds. Null when it couldn't be read, or may be another page's. Without HTML, some of it can be missing. */
	content: ExtractedPage | null;
	/** Null when they couldn't be read. */
	charsets: PageCharsets | null;
	/** The address the page sent the browser on to while it was read, or null. */
	nextUrl: URL | null;
};

/**
 * Take the HTML and links of a loaded page, and make sure that they are that page's and whole.
 * @param page The page, which shows HTML
 * @param load How it was loaded
 * @param options The time limit, and what cancels the crawl
 * @return A promise that resolves to what was taken. It rejects only when the crawl is cancelled
 */
export async function capturePage(page: Page, load: PageLoad, options: PageCaptureOptions): Promise<PageCapture> {
	const { timeoutMs, signal } = options;
	const capture: PageCapture = { html: null, problem: null, content: null, charsets: null, nextUrl: null };
	try {
		capture.content = await extractPage(page, { timeoutMs, signal });
		capture.charsets = parseCharsets(
			await waitWithTimeout(page.evaluate(readCharsetsInPage), timeoutMs, BUSY_TEXT, signal),
		);
		capture.html = await waitWithTimeout(page.content(), timeoutMs, BUSY_TEXT, signal);
	} catch (err) {
		signal?.throwIfAborted();
		capture.problem = getErrorMessage(err);
	}

	if (!load.isShown()) {
		// All of it may be the next page's.
		const contentUrl = capture.content && parseHttpUrl(capture.content.url);
		if (!contentUrl || getUrlKey(contentUrl) !== load.finalUrl) capture.content = null;
		return { ...capture, html: null, problem: MOVED_TEXT, charsets: null, nextUrl: parseHttpUrl(page.url()) };
	}
	return load.isCutOff ? { ...capture, html: null, problem: CUT_OFF_TEXT } : capture;
}

/** What `readCharsetsInPage` gives. */
type FoundCharsets = { page: string; scripts: [address: string, charset: string][] };

/**
 * Read the character sets of a page and its scripts. Playwright sends this function to the page as text, so it must
 * stand alone.
 * @return The character sets, with each script's full address
 */
function readCharsetsInPage(): FoundCharsets {
	const scripts = [...document.querySelectorAll<HTMLScriptElement>("script[src][charset]")];
	return { page: document.characterSet, scripts: scripts.map(({ src, charset }) => [src, charset]) };
}

/** Sort the character sets by the keys of the scripts' addresses. */
function parseCharsets({ page, scripts }: FoundCharsets): PageCharsets {
	const entries = scripts.flatMap(([address, charset]): [string, string][] => {
		const url = parseHttpUrl(address);
		return url ? [[getUrlKey(url), charset]] : [];
	});
	return { page, scripts: new Map(entries) };
}

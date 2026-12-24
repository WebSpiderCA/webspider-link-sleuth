import type { Logger } from "../types/logger";
import type { HttpAnswer } from "./httpClient";
import type { SiteAnswer, SiteClient } from "./siteClient";

import { findChallenge, judgeAnswer } from "./answerStatus";
import { waitWithTimeout } from "./cancel";
import { formatBytes } from "./format";
import { readBytes } from "./httpClient";
import { getUrlKey } from "./url";

/** The longest wait for an answer to HEAD. Servers that don't know it often say nothing at all. */
const HEAD_TIMEOUT_MS = 10_000;
const HTTP_ERROR_MIN = 400;
const HTTP_TOO_MANY_REQUESTS = 429;

/** The most of a style sheet to read. Even those of large frameworks have less than one of these. */
const MAX_CSS_BYTES = 10 * 1024 * 1024;
const CSS_TYPE = "text/css";
/** A style sheet's address that answers with a page, such as "not found" with status 200, has no CSS in it. */
const HTML_TYPE_PATTERN = /^(?:text\/html|application\/xhtml\+xml)/i;

type LinkCheckerOptions = {
	timeoutMs: number;
	/** Cancels the crawl. */
	signal?: AbortSignal;
};

/** What came of an address, and its text when it is a style sheet. */
export type LinkAnswer = SiteAnswer<string>;

/**
 * LinkChecker finds out whether an address works without opening it, and without downloading it. Style sheets are the
 * exception: they are read, because they load more files.
 */
export class LinkChecker {
	private client: SiteClient;
	private logger: Logger;
	private timeoutMs: number;
	private signal: AbortSignal | undefined;

	/**
	 * Create the checker for one crawl.
	 * @param client Makes the requests
	 * @param logger Gets a warning when a style sheet is too long to read
	 * @param options The time limit, and what cancels the crawl
	 */
	public constructor(client: SiteClient, logger: Logger, { timeoutMs, signal }: LinkCheckerOptions) {
		this.client = client;
		this.logger = logger;
		this.timeoutMs = timeoutMs;
		this.signal = signal;
	}

	/**
	 * Check an address: with HEAD first, and with GET when that isn't to be trusted.
	 * @param url The address
	 * @param isCss Whether it is used as a style sheet
	 * @return A promise that resolves to what came of it. `content` is the CSS, or null when it isn't a style sheet. It
	 * rejects only when the crawl is cancelled or the browser is gone
	 */
	public async check(url: URL, isCss: boolean): Promise<LinkAnswer> {
		if (isCss) return this.readCss(url);
		const timeoutMs = Math.min(HEAD_TIMEOUT_MS, this.timeoutMs);
		const answer = await this.client.request<string>(url, { method: "HEAD", timeoutMs });
		if (answer.contentType === CSS_TYPE && judgeAnswer(answer).status === "ok") return this.readCss(url);
		return isFinal(answer) ? answer : this.confirm(url);
	}

	/**
	 * Ask for an address with GET, and stop after the headers.
	 * @param url The address
	 * @param isRetried Whether to ask once more when the connection breaks
	 * @return A promise that resolves to what came of it
	 */
	public async confirm(url: URL, isRetried = true): Promise<LinkAnswer> {
		return this.client.request<string>(url, { method: "GET", isRetried });
	}

	/**
	 * Check a style sheet, and read it.
	 * @param url Its address
	 * @return A promise that resolves to what came of it, the CSS included
	 */
	private async readCss(url: URL): Promise<LinkAnswer> {
		return this.client.request<string>(url, { method: "GET", read: (answer) => this.readCssText(url, answer) });
	}

	/**
	 * Read the text of a style sheet.
	 * @param url Its address
	 * @param answer The answer
	 * @return A promise that resolves to the text, "" when the answer isn't a style sheet. It rejects when the text
	 * doesn't arrive whole
	 */
	private async readCssText(url: URL, { status, headers, openBody }: HttpAnswer): Promise<string> {
		if (status >= HTTP_ERROR_MIN || HTML_TYPE_PATTERN.test(headers["content-type"] ?? "")) return "";
		const seconds = this.timeoutMs / 1000;
		const message = `The style sheet didn't arrive within ${seconds} seconds`;
		const bytes = await waitWithTimeout(readBytes(openBody(), MAX_CSS_BYTES), this.timeoutMs, message, this.signal);
		if (bytes.length > MAX_CSS_BYTES) {
			const limit = formatBytes(MAX_CSS_BYTES);
			this.logger.warn(`Only the first ${limit} of a style sheet were read for links: ${getUrlKey(url)}`);
		}
		return new TextDecoder().decode(bytes);
	}
}

/**
 * Check whether an answer to HEAD says all there is to know.
 * @param answer The answer
 * @return False when GET may get another one: some servers answer HEAD with an error, or not at all
 */
function isFinal(answer: LinkAnswer): boolean {
	if (answer.status === null) return answer.failure === "unreachable";
	if (answer.status === HTTP_TOO_MANY_REQUESTS || answer.error !== null) return true;
	// A site that shows a test for people gets no second request.
	return answer.status < HTTP_ERROR_MIN || findChallenge(answer.headers) !== null;
}

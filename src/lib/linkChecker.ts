import type { Logger } from "../types/logger";
import type { HttpAnswer } from "./httpClient";
import type { SiteAnswer, SiteClient } from "./siteClient";

import { findChallenge, judgeAnswer } from "./answerStatus";
import { decodeText } from "./charset";
import { formatBytes } from "./format";
import { readBytes } from "./httpClient";
import { getUrlKey } from "./url";

/** The longest wait for an answer to HEAD. Servers that don't know it often say nothing at all. */
const HEAD_TIMEOUT_MS = 10_000;
/** The first status without an answer's own content, the first that is an error, and the one for too many requests. */
const HTTP_REDIRECT_MIN = 300;
const HTTP_ERROR_MIN = 400;
const HTTP_TOO_MANY_REQUESTS = 429;

/** The most of a style sheet to read. Even those of large frameworks have less than one of these. */
const MAX_CSS_BYTES = 10 * 1024 * 1024;
/** What a style sheet's answer says it is, and its `content-type` header as written. */
const CSS_TYPE = "text/css";
const CSS_TYPE_PATTERN = /^text\/css\s*(?:;|$)/i;
/** A style sheet's address that answers with a page, such as "not found" with status 200, has no CSS in it. */
const HTML_TYPE_PATTERN = /^(?:text\/html|application\/xhtml\+xml)/i;

/** What came of an address, and its text when it is a style sheet. */
type LinkAnswer = SiteAnswer<string>;

/**
 * LinkChecker finds out whether an address works without opening it, and without downloading it. Style sheets are the
 * exception: they are read, because they load more files.
 */
export class LinkChecker {
	private client: SiteClient;
	private logger: Logger;
	private timeoutMs: number;

	/**
	 * Create the checker for one crawl.
	 * @param client Makes the requests
	 * @param logger Gets a warning when a style sheet is too long to read
	 * @param timeoutMs The longest wait for an answer, and for a whole style sheet, in milliseconds
	 */
	public constructor(client: SiteClient, logger: Logger, timeoutMs: number) {
		this.client = client;
		this.logger = logger;
		this.timeoutMs = timeoutMs;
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
		if (isFinal(answer)) return answer;
		// HEAD may not have said that it is a style sheet.
		const read = async (got: HttpAnswer): Promise<string | null> =>
			CSS_TYPE_PATTERN.test(got.headers["content-type"] ?? "") ? this.readCssText(url, got) : null;
		return this.client.request<string | null>(url, { method: "GET", read });
	}

	/**
	 * Ask once for an address with GET, and stop after the headers.
	 * @param url The address
	 * @return A promise that resolves to what came of it
	 */
	public async confirm(url: URL): Promise<LinkAnswer> {
		return this.client.request<string>(url, { method: "GET", isRetried: false });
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
		const contentType = headers["content-type"] ?? "";
		// A redirect ends here when it leads to an app. Chrome doesn't give the body of one.
		if (status >= HTTP_REDIRECT_MIN || HTML_TYPE_PATTERN.test(contentType)) return "";
		const bytes = await readBytes(openBody(), MAX_CSS_BYTES, this.timeoutMs);
		if (bytes.length > MAX_CSS_BYTES) {
			const limit = formatBytes(MAX_CSS_BYTES);
			this.logger.warn(`Only the first ${limit} of a style sheet were read for links: ${getUrlKey(url)}`);
		}
		return decodeText(bytes.subarray(0, MAX_CSS_BYTES), { kind: "css", contentType }).text;
	}
}

/**
 * Check whether an answer to HEAD says all there is to know.
 * @param answer The answer
 * @return False when GET may get another one: some servers answer HEAD with an error, or not at all
 */
function isFinal(answer: LinkAnswer): boolean {
	if (answer.status === null) return answer.failure === "unreachable";
	// The browser has asked with GET already.
	if (answer.isFromBrowser) return true;
	if (answer.status === HTTP_TOO_MANY_REQUESTS || answer.error !== null) return true;
	// A site that shows a test for people gets no second request.
	return answer.status < HTTP_ERROR_MIN || findChallenge(answer.headers) !== null;
}

import type { HttpAnswer, HttpRequest, RequestClient } from "./httpClient";
import type { PagePool } from "./pagePool";
import type { CDPSession, Page } from "playwright-core";

import { errors } from "playwright-core";

import { Readable } from "node:stream";

import { getBrowserErrorText, isDroppedConnection, waitIfClosing } from "./browserErrors";
import { waitWithTimeout } from "./cancel";
import { formatQuantity } from "./format";
import { RequestError } from "./httpClient";

/** How Chrome says that an address, or what it needs to get there, doesn't answer as it should. */
const NETWORK_ERROR_PATTERN = /net::ERR_(?!ABORTED)/;

/** An answer whose headers are there, as Chrome's DevTools protocol tells it. */
type StoppedAnswer = {
	requestId: string;
	responseStatusCode?: number;
	responseHeaders?: Array<{ name: string; value: string }>;
};

/** BrowserError says that the browser failed, and not the address it was asked for. */
export class BrowserError extends Error {}

type PageClientOptions = {
	/** Says whether the browser still runs. */
	isBrowserRunning: () => boolean;
	/** Cancels the crawl. */
	signal?: AbortSignal;
};

/**
 * PageClient makes a request with the browser: it opens the address in a page, and closes that as soon as the answer's
 * headers are there. It is for addresses whose certificate Node can't check, but the browser can.
 */
export class PageClient implements RequestClient {
	private pool: PagePool;
	private options: PageClientOptions;

	/**
	 * Create the client for one crawl.
	 * @param pool Opens the pages. Not the one for the crawl's own pages: a page can need an answer from this client while
	 * it is open, and would wait for itself
	 * @param options What tells that the browser is gone, and what cancels the crawl
	 */
	public constructor(pool: PagePool, options: PageClientOptions) {
		this.pool = pool;
		this.options = options;
	}

	/**
	 * Make one request. It is always a GET with the browser's own headers. Redirects aren't followed.
	 * @param request The address and the time limit
	 * @param read Gets the answer as soon as its headers are there. The page is closed when it is done
	 * @return A promise that resolves to what `read` gives. It rejects with a `RequestError` when there was no answer, with
	 * a `BrowserError` when that says nothing about the address, and with the signal's reason when the crawl is cancelled
	 */
	public async request<T>(request: HttpRequest, read: (answer: HttpAnswer) => Promise<T>): Promise<T> {
		const { isBrowserRunning, signal } = this.options;
		let isOpen = false;
		try {
			return await this.pool.run((page) => {
				isOpen = true;
				return requestInPage(page, request, read);
			});
		} catch (err) {
			signal?.throwIfAborted();
			await waitIfClosing(err, this.options);
			if (isOpen && isBrowserRunning()) throw err;
			throw new BrowserError(getBrowserErrorText(err), { cause: err });
		}
	}
}

/**
 * Make a request in a page. The browser is stopped at the answer's headers, so the page never shows it, and no script in
 * it runs.
 * @param page A page that has shown nothing yet
 * @param request The address and the time limit
 * @param read Gets the answer
 * @return A promise that resolves to what `read` gives
 */
async function requestInPage<T>(
	page: Page,
	{ url, timeoutMs, signal }: HttpRequest,
	read: (answer: HttpAnswer) => Promise<T>,
): Promise<T> {
	const cdp = await page.context().newCDPSession(page);
	const answering = new Promise<StoppedAnswer>((resolve) => {
		cdp.on("Fetch.requestPaused", (event) => {
			if (event.responseStatusCode !== undefined) resolve(event);
			// There is no answer. Going on makes the page say why.
			else void cdp.send("Fetch.continueRequest", { requestId: event.requestId }).catch(() => {});
		});
	});
	await cdp.send("Fetch.enable", { patterns: [{ requestStage: "Response", resourceType: "Document" }] });
	const opening = page.goto(url.href, { waitUntil: "commit", timeout: timeoutMs, signal });
	const answer = await Promise.race([answering, opening.then(() => answering)]).catch((err: unknown) => {
		throw toRequestError(err);
	});
	return read({
		status: answer.responseStatusCode ?? 0,
		headers: getHeaders(answer),
		openBody: () => Readable.from(readBody(cdp, answer, timeoutMs, signal), { objectMode: false }),
	});
}

/**
 * Get an answer's headers in the form `HttpClient` gives them.
 * @param answer The answer
 * @return The headers, with their names in lower case. Those of a repeated one are joined.
 * Cookies aren't among them: the browser keeps them itself
 */
function getHeaders({ responseHeaders = [] }: StoppedAnswer): Record<string, string> {
	const headers = new Map<string, string>();
	for (const { name, value: text } of responseHeaders) {
		const key = name.toLowerCase();
		// Node gives each byte as one character, and the browser reads them as UTF-8.
		const value = Buffer.from(text, "utf8").toString("latin1");
		const before = headers.get(key);
		headers.set(key, before === undefined ? value : `${before}, ${value}`);
	}
	return Object.fromEntries(headers);
}

/**
 * Read the body of an answer. The browser has undone its compression, and says nothing when the connection breaks in the
 * middle: only the length tells, when the site gives one.
 * @param cdp The connection to its page
 * @param answer The answer
 * @param timeoutMs The longest wait for each next piece
 * @param signal Cancels the crawl
 */
async function* readBody(
	cdp: CDPSession,
	answer: StoppedAnswer,
	timeoutMs: number,
	signal?: AbortSignal,
): AsyncGenerator<Buffer> {
	const headers = getHeaders(answer);
	// The length of a compressed body is that of what was sent.
	const fullLength = headers["content-encoding"] ? 0 : Number(headers["content-length"] ?? 0);
	let length = 0;
	const lateError = new RequestError(`No answer within ${formatQuantity(timeoutMs / 1000, "second")}`, "timeout");
	try {
		const { stream } = await cdp.send("Fetch.takeResponseBodyAsStream", { requestId: answer.requestId });
		for (;;) {
			const reading = cdp.send("IO.read", { handle: stream });
			const { data, base64Encoded, eof } = await waitWithTimeout(reading, timeoutMs, lateError, signal);
			const piece = Buffer.from(data, base64Encoded ? "base64" : "utf8");
			length += piece.length;
			yield piece;
			if (eof) break;
		}
		if (length < fullLength) throw new RequestError("The connection broke in the middle of the answer", "dropped");
	} catch (err) {
		signal?.throwIfAborted();
		throw err instanceof RequestError ? err : toRequestError(err);
	}
}

/**
 * Tell what a failure of the browser means for the address.
 * @param err What Playwright threw
 * @return A `RequestError` when the address didn't answer, and a `BrowserError` when nobody knows
 */
function toRequestError(err: unknown): RequestError | BrowserError {
	const text = getBrowserErrorText(err);
	if (err instanceof errors.TimeoutError) return new RequestError(text, "timeout", { cause: err });
	if (!NETWORK_ERROR_PATTERN.test(text)) return new BrowserError(text, { cause: err });
	return new RequestError(text, isDroppedConnection(text) ? "dropped" : "unreachable", { cause: err });
}

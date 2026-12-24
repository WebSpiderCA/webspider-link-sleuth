import type { PageLoad, RedirectHop } from "../types/browser";
import type { Frame, Page, Request, Response } from "playwright-core";

import { errors } from "playwright-core";

import { sleep, waitWithTimeout } from "./cancel";

/** How long a loaded page gets to finish its own requests, such as those that fetch its content. */
const NETWORK_IDLE_TIMEOUT_MS = 3000;
/** Playwright waits without a limit when it gets 0. */
const MIN_TIMEOUT_MS = 1;

// A redirect's status is 300 to 399 (RFC 9110, section 15.4).
const REDIRECT_MIN_STATUS = 300;
const REDIRECT_MAX_STATUS = 399;

/** The address of a page that came from a server, unlike `about:blank` and Chrome's own error page. */
const WEB_PAGE_PATTERN = /^https?:/;
/** What Chrome shows as an HTML page. */
const HTML_TYPES: ReadonlySet<string> = new Set(["text/html", "application/xhtml+xml"]);
/**
 * How opening an address fails although the server answered: the answer is a file to download, it has no content (204),
 * or it is an error without a body.
 */
const NOTHING_SHOWN_PATTERN = /Download is starting|net::ERR_ABORTED|net::ERR_HTTP_RESPONSE_CODE_FAILURE/;

type PageLoadOptions = {
	/** The longest wait for the page, in milliseconds. */
	timeoutMs: number;
	/** An extra wait once the page is ready (`--wait`), in milliseconds. */
	waitMs?: number;
	/** Cancels the crawl. */
	signal?: AbortSignal;
};

/**
 * Open an address in a page, and wait until it has loaded and its network is quiet.
 * @param page A page that has shown nothing yet
 * @param url The address
 * @param options Time limits, and what cancels the crawl
 * @return A promise that resolves to what the server answered, errors such as 404 included. It rejects when there was no
 * answer, when the page wasn't there in time, and with the signal's reason when the crawl is cancelled
 */
export async function loadPage(page: Page, url: string, options: PageLoadOptions): Promise<PageLoad> {
	const { timeoutMs, waitMs = 0, signal } = options;
	const deadline = performance.now() + timeoutMs;
	const answers = new AnswerLog(page);
	try {
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs, signal });
	} catch (err) {
		signal?.throwIfAborted();
		if (!(err instanceof Error) || !NOTHING_SHOWN_PATTERN.test(err.message)) throw err;
		const answer = answers.getLast();
		if (!answer) throw err;
		// A page that sends the browser on before it has loaded ends here too. The next page is then on its way.
		if (!answers.wasShown(answer)) return answers.getPageLoad(answer, { isHtml: false, isComplete: true });
	}

	const isComplete = await waitUntilLoaded(page, deadline, signal);
	if (waitMs > 0) await sleep(waitMs, signal);
	signal?.throwIfAborted();

	const answer = answers.getLastShown();
	if (!answer || !WEB_PAGE_PATTERN.test(page.url())) {
		// The page sent the browser on by itself, and Chrome now shows an error page of its own.
		const last = answers.getLast();
		if (last && !answers.wasShown(last)) return answers.getPageLoad(last, { isHtml: false, isComplete });
		throw new Error("The page sent the browser on to an address that didn't open.");
	}
	const shownType = await waitWithTimeout(
		page.evaluate(() => document.contentType),
		timeoutMs,
		"The page is too busy to be read.",
		signal,
	);
	return answers.getPageLoad(answer, { isHtml: HTML_TYPES.has(shownType), isComplete, shownType });
}

/**
 * Wait until a page and what it uses have loaded, then until its network is quiet for half a second.
 * @param page The page
 * @param deadline When the time is up, on `performance.now()`'s clock
 * @param signal Cancels the crawl
 * @return A promise that resolves to false when something was still loading at the end
 */
async function waitUntilLoaded(page: Page, deadline: number, signal?: AbortSignal): Promise<boolean> {
	const getTimeLeft = (): number => Math.max(MIN_TIMEOUT_MS, deadline - performance.now());
	try {
		await page.waitForLoadState("load", { timeout: getTimeLeft(), signal });
	} catch (err) {
		signal?.throwIfAborted();
		if (!(err instanceof errors.TimeoutError)) throw err;
		return false;
	}
	try {
		const timeout = Math.min(NETWORK_IDLE_TIMEOUT_MS, getTimeLeft());
		await page.waitForLoadState("networkidle", { timeout, signal });
	} catch (err) {
		signal?.throwIfAborted();
		// Some pages are never quiet, such as those that ask for news all the time.
		if (!(err instanceof errors.TimeoutError)) throw err;
	}
	return true;
}

/** What is known about a page besides the server's answer. */
type ShownPage = Pick<PageLoad, "isHtml" | "isComplete"> & { shownType?: string };

/**
 * AnswerLog keeps the server's answers for the page itself, not for what it uses, and which of them the page showed. A
 * page can send the browser on by itself, so there can be more than one.
 */
class AnswerLog {
	private answers: Response[];
	private shownUrls: Set<string>;

	/**
	 * Start listening to a page.
	 * @param page A page that has shown nothing yet
	 */
	public constructor(page: Page) {
		this.answers = [];
		this.shownUrls = new Set<string>();
		const isMainFrame = (frame: Frame): boolean => frame === page.mainFrame();
		page.on("response", (response) => {
			const request = response.request();
			if (request.isNavigationRequest() && isMainFrame(request.frame())) this.answers.push(response);
		});
		page.on("framenavigated", (frame) => {
			if (isMainFrame(frame)) this.shownUrls.add(removeFragment(frame.url()));
		});
	}

	/**
	 * Get the last answer that isn't a redirect.
	 * @return The answer, or null when there is none
	 */
	public getLast(): Response | null {
		return this.answers.filter((answer) => !isRedirect(answer)).at(-1) ?? null;
	}

	/**
	 * Get the answer the page shows now.
	 * @return The answer, or null when it shows none
	 */
	public getLastShown(): Response | null {
		return this.getShown().at(-1) ?? null;
	}

	/**
	 * Check whether the page showed an answer. It doesn't show a download, or a page that is still on its way.
	 * @param answer The answer
	 * @return True when it did
	 */
	public wasShown(answer: Response): boolean {
		return !isRedirect(answer) && this.shownUrls.has(removeFragment(answer.url()));
	}

	/**
	 * Describe an answer, and how the browser got there.
	 * @param answer The answer
	 * @param shown What is known about the page
	 * @return The result for the caller
	 */
	public getPageLoad(answer: Response, { isHtml, isComplete, shownType = "" }: ShownPage): PageLoad {
		const headers = answer.headers();
		const [headerType] = (headers["content-type"] ?? "").split(";", 1);
		const pagesBefore = this.getShown().filter((page) => page !== answer);
		return {
			finalUrl: removeFragment(answer.url()),
			status: answer.status(),
			headers,
			contentType: headerType.trim().toLowerCase() || shownType,
			redirects: [
				...pagesBefore.flatMap((page) => [...this.getRedirects(page), toHop(page)]),
				...this.getRedirects(answer),
			],
			isHtml,
			isComplete,
			response: answer,
		};
	}

	/** Get the answers the page showed, in order. */
	private getShown(): Response[] {
		return this.answers.filter((answer) => this.wasShown(answer));
	}

	/**
	 * Get the redirects that led to an answer.
	 * @param answer The answer
	 * @return The redirects in order
	 */
	private getRedirects(answer: Response): RedirectHop[] {
		const hops: RedirectHop[] = [];
		let request: Request | null = answer.request().redirectedFrom();
		while (request) {
			const redirect = this.answers.find((candidate) => candidate.request() === request);
			if (redirect) hops.unshift(toHop(redirect));
			request = request.redirectedFrom();
		}
		return hops;
	}
}

/** Check whether an answer sends the browser to another address. */
function isRedirect(answer: Response): boolean {
	// Without an address to go to, the browser shows the answer itself.
	return (
		answer.status() >= REDIRECT_MIN_STATUS &&
		answer.status() <= REDIRECT_MAX_STATUS &&
		answer.headers().location !== undefined
	);
}

/** Get an answer as a step on the way to the next one. */
function toHop(answer: Response): RedirectHop {
	return { url: removeFragment(answer.url()), status: answer.status() };
}

/** Remove the fragment from an address. */
function removeFragment(url: string): string {
	return url.split("#", 1)[0];
}

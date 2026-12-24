import type { PageLoad, RedirectHop } from "../types/browser";
import type { Frame, Page, Request, Response } from "playwright-core";

import { errors } from "playwright-core";

import { sleep, waitWithTimeout } from "./cancel";
import { getUrlKey, parseHttpUrl } from "./url";

/** How long a loaded page gets to finish its own requests, such as those that fetch its content. */
const NETWORK_IDLE_TIMEOUT_MS = 3000;
/** Playwright waits without a limit when it gets 0. */
const MIN_TIMEOUT_MS = 1;
/** How long a page that was still loading when the time ran out gets to say what it shows. */
const READ_TIMEOUT_MS = 5000;

/** The statuses that make Chrome go to the address in `Location`. It shows the others, such as 300, as the page. */
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** What Chrome shows as an HTML page. */
const HTML_TYPES: ReadonlySet<string> = new Set(["text/html", "application/xhtml+xml"]);
/**
 * How opening an address fails although the server answered: the answer is a file to download, it has no content (204),
 * or it is an error without a body.
 */
const NOTHING_SHOWN_PATTERN = /Download is starting|net::ERR_ABORTED|net::ERR_HTTP_RESPONSE_CODE_FAILURE/;
/** How reading a page fails when the next one takes its place meanwhile. */
const PAGE_REPLACED_PATTERN = /Execution context was destroyed/;

type PageLoadOptions = {
	/** The longest wait for the page, in milliseconds. One that is still loading then gets up to 5 seconds to be read. */
	timeoutMs: number;
	/** An extra wait once the page is ready (`--wait`), in milliseconds. Not part of `timeoutMs`. */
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
	const answers = new AnswerLog();
	answers.listenTo(page);
	try {
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs, signal });
	} catch (err) {
		signal?.throwIfAborted();
		if (!(err instanceof Error) || !NOTHING_SHOWN_PATTERN.test(err.message)) throw err;
		const answer = answers.getLast();
		if (!answer) throw err;
		// A page that sends the browser on before it has loaded ends here too. The next page is then on its way.
		if (!answers.getLastShown()) return answers.getPageLoad(answer, { isHtml: false, isComplete: true });
	}

	let isComplete: boolean;
	let isTimeUp: boolean;
	let shownType: string;
	let answer: Response | null;
	// The page can send the browser on at any moment. The next one then gets the same waits, until the time is up.
	for (;;) {
		const firstAnswer = answers.getLastShown();
		isComplete = await waitUntilLoaded(page, deadline, signal);
		isTimeUp = performance.now() >= deadline;
		if (!isTimeUp && answers.getLastShown() !== firstAnswer) continue;

		if (waitMs > 0) await sleep(waitMs, signal);
		signal?.throwIfAborted();
		const readTimeoutMs = Math.max(deadline - performance.now(), Math.min(READ_TIMEOUT_MS, timeoutMs));
		shownType = await getShownType(page, readTimeoutMs, signal);
		answer = answers.getLastShown();
		if (answer === firstAnswer) break;
		// How much of a page that came this late has loaded is unknown.
		isComplete = false;
		if (isTimeUp) break;
	}

	if (!answer || !parseHttpUrl(page.url())) {
		// The page sent the browser on by itself, and Chrome now shows an error page of its own, or an empty one.
		const last = answers.getLast();
		if (last && !answers.wasShown(last)) return answers.getPageLoad(last, { isHtml: false, isComplete });
		throw new Error("The page sent the browser on to an address that didn't open.");
	}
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

/**
 * Get what type of document a page shows, once all its HTML is there. When the next page takes its place meanwhile, that
 * one is asked.
 * @param page The page
 * @param timeoutMs The longest wait, in milliseconds
 * @param signal Cancels the crawl
 * @return A promise that resolves to the type, or to "" when Chrome shows a page of its own. It rejects when the page
 * doesn't answer in time, or keeps sending the browser on
 */
async function getShownType(page: Page, timeoutMs: number, signal?: AbortSignal): Promise<string> {
	const deadline = performance.now() + timeoutMs;
	let timeoutMsg = "The page is too busy to be read.";
	while (parseHttpUrl(page.url())) {
		try {
			return await waitWithTimeout(
				page.evaluate(readTypeInPage),
				Math.max(MIN_TIMEOUT_MS, deadline - performance.now()),
				timeoutMsg,
				signal,
			);
		} catch (err) {
			signal?.throwIfAborted();
			if (!(err instanceof Error) || !PAGE_REPLACED_PATTERN.test(err.message)) throw err;
			timeoutMsg = "The page sent the browser on, and the next one couldn't be read in time.";
			if (performance.now() >= deadline) throw new Error(timeoutMsg, { cause: err });
		}
	}
	return "";
}

/**
 * Read the document's type, once all its HTML is there. Playwright sends this function to the page as text, so it must
 * stand alone.
 * @return A promise that resolves to the type
 */
async function readTypeInPage(): Promise<string> {
	if (document.readyState === "loading") {
		await new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
	}
	return document.contentType;
}

/** What is known about a page besides the server's answer. */
type ShownPage = Pick<PageLoad, "isHtml" | "isComplete"> & { shownType?: string };

/**
 * AnswerLog keeps the server's answers for the page itself, not for what it uses, and which of them the page showed. A
 * page can send the browser on by itself, so there can be more than one.
 */
class AnswerLog {
	private answers: Response[];
	private shown: Set<Response>;

	public constructor() {
		this.answers = [];
		this.shown = new Set<Response>();
	}

	/**
	 * Start listening to a page.
	 * @param page A page that has shown nothing yet
	 */
	public listenTo(page: Page): void {
		const isMainFrame = (frame: Frame): boolean => frame === page.mainFrame();
		page.on("response", (response) => {
			const request = response.request();
			if (request.isNavigationRequest() && isMainFrame(request.frame())) this.answers.push(response);
		});
		page.on("framenavigated", (frame) => {
			if (!isMainFrame(frame)) return;
			// The answer comes first, then the page that shows it. An address that only a script set has no answer.
			const url = toKey(frame.url());
			const answer = this.answers.filter((other) => canBeShown(other) && toKey(other.url()) === url).at(-1);
			if (answer) this.shown.add(answer);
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
		return this.shown.has(answer);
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
			finalUrl: toKey(answer.url()),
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
	return REDIRECT_STATUSES.has(answer.status()) && answer.headers().location !== undefined;
}

/** Check whether a page can show an answer. Chrome gives up the request for a download, or an answer without content. */
function canBeShown(answer: Response): boolean {
	return !isRedirect(answer) && answer.request().failure() === null;
}

/** Get an answer as a step on the way to the next one. */
function toHop(answer: Response): RedirectHop {
	return { url: toKey(answer.url()), status: answer.status() };
}

/** Get the key of an address, by which the browser's names for one page can be compared. Others stay as they are. */
function toKey(address: string): string {
	const url = parseHttpUrl(address);
	return url ? getUrlKey(url) : address;
}

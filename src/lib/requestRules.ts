import type { BrowserContext, Page, Route } from "playwright-core";

import { parseHttpUrl } from "./url";

/** What `--block-media` stops, as Playwright names them. */
const MEDIA_TYPES: ReadonlySet<string> = new Set(["image", "media", "font"]);
/** A header Playwright leaves out without a word when it is set for one request. */
const COOKIE_HEADER = "cookie";

/** What to do with the requests pages make. */
type RequestRules = {
	/** Whether pages send the user's headers (`addOwnHeaders`). One that a profile has kept was made without them. */
	hasHeaders: boolean;
	blockMedia: boolean;
};

/**
 * Check the user's headers and put their names in lower case, as Playwright has them.
 * @param headers The headers
 * @return The same headers
 */
export function parseOwnHeaders(headers: Readonly<Record<string, string>>): Record<string, string> {
	const entries = Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]);
	if (entries.some(([name]) => name === COOKIE_HEADER)) {
		throw new Error("Cookies can't be given as a header. Use --cookie instead.");
	}
	return Object.fromEntries(entries) as Record<string, string>;
}

/**
 * Make a browser follow the rules in every page. Without anything to do it changes nothing, because looking at each
 * request also turns off the browser's cache.
 * @param context The browser's context
 * @param rules What to do
 * @return A promise that resolves when the rules hold
 */
export async function applyRequestRules(context: BrowserContext, rules: RequestRules): Promise<void> {
	if (!rules.blockMedia && !rules.hasHeaders) return;
	await context.route("**/*", (route) => handleRequest(route, rules));
}

/**
 * Make a page send the user's headers with each request to their site. Each step of a redirect is looked at by itself:
 * Playwright's own way to set headers repeats them to whatever site a redirect leads to. Frames of other sites run apart
 * from the page, so what they ask of the user's site goes without the headers.
 * @param page A page that has shown nothing yet
 * @param headers The headers, with their names in lower case
 * @param isOwnUrl Says which addresses get them
 * @return A promise that resolves when it holds for every request from now on
 */
export async function addOwnHeaders(
	page: Page,
	headers: Readonly<Record<string, string>>,
	isOwnUrl: (url: URL) => boolean,
): Promise<void> {
	if (Object.keys(headers).length === 0) return;
	const cdp = await page.context().newCDPSession(page);
	const send = async (requestId: string, request: { url: string; headers: Record<string, string> }): Promise<void> => {
		const url = parseHttpUrl(request.url);
		try {
			const isOwn = url !== null && isOwnUrl(url);
			await cdp.send("Fetch.continueRequest", {
				requestId,
				...(isOwn && { headers: mergeHeaders(request.headers, headers) }),
			});
		} catch {
			// The page was closed, or the browser refused a header. An unanswered request would wait for ever: end it.
			await cdp.send("Fetch.failRequest", { requestId, errorReason: "Failed" }).catch(() => {
				/* It ended with its page. */
			});
		}
	};
	cdp.on("Fetch.requestPaused", ({ requestId, request }) => void send(requestId, request));
	await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
}

/**
 * Put the user's headers among a request's own, in the form Chrome's DevTools protocol has them.
 * @param headers The request's headers
 * @param ownHeaders The user's, with their names in lower case. They replace those of the same name
 * @return All headers
 */
function mergeHeaders(
	headers: Readonly<Record<string, string>>,
	ownHeaders: Readonly<Record<string, string>>,
): Array<{ name: string; value: string }> {
	const others = Object.entries(headers).filter(([name]) => !(name.toLowerCase() in ownHeaders));
	return [...others, ...Object.entries(ownHeaders)].map(([name, value]) => ({ name, value }));
}

/**
 * Make a page ask for nothing more, before it is closed. When a page closes, Chrome lets the requests go that wait for
 * the rules: without the user's headers, and those that `--block-media` stops too.
 * @param page The page. It can't be used after this
 * @return A promise that resolves when its scripts and its loading have stopped
 */
export async function stopRequests(page: Page): Promise<void> {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Emulation.setScriptExecutionDisabled", { value: true });
	await cdp.send("Page.stopLoading");
}

/**
 * Let one request go on, or stop it.
 * @param route The request
 * @param rules What to do
 * @return A promise that resolves when the request is on its way. It never rejects
 */
async function handleRequest(route: Route, rules: RequestRules): Promise<void> {
	const request = route.request();
	try {
		if (rules.blockMedia && MEDIA_TYPES.has(request.resourceType())) {
			await route.abort();
			return;
		}
		await route.continue();
	} catch {
		// The page was closed. An unanswered request would wait for ever: end it.
		await route.abort().catch(() => {
			/* It ended with its page. */
		});
	}
}

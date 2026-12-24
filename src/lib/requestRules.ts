import type { BrowserContext, Page, Route } from "playwright-core";

import { parseHttpUrl } from "./url";

/** What `--block-media` stops, as Playwright names them. */
const MEDIA_TYPES: ReadonlySet<string> = new Set(["image", "media", "font"]);
/** A header Playwright leaves out without a word when it is set for one request. */
const COOKIE_HEADER = "cookie";

/** What to do with the requests pages make. */
type RequestRules = {
	/** The user's headers, with their names in lower case. */
	headers: Readonly<Record<string, string>>;
	/** Says which addresses get the headers. */
	isOwnUrl: (url: URL) => boolean;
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
	if (!rules.blockMedia && Object.keys(rules.headers).length === 0) return;
	await context.route("**/*", (route) => handleRequest(route, rules));
}

/**
 * Make a page ask for nothing more, before it is closed. When a page closes, Chrome lets the requests go that wait for
 * `handleRequest`: without the user's headers, and those that `--block-media` stops too.
 * @param page The page. It can't be used after this
 * @return A promise that resolves when its scripts and its loading have stopped
 */
export async function stopRequests(page: Page): Promise<void> {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Emulation.setScriptExecutionDisabled", { value: true });
	await cdp.send("Page.stopLoading");
}

/**
 * Let one request go on, with the user's headers when it is for their site, or stop it.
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
		const url = parseHttpUrl(request.url());
		const isOwn = url !== null && rules.isOwnUrl(url);
		await route.continue(isOwn ? { headers: { ...request.headers(), ...rules.headers } } : {});
	} catch {
		// The page was closed, or the browser refused a header. An unanswered request would wait for ever: end it.
		await route.abort().catch(() => {
			/* It ended with its page. */
		});
	}
}

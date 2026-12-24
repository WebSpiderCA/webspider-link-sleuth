import type { FoundBrowser } from "../types/browser";
import type { CrawlOptions } from "../types/crawl";

import { findBrowsers, getBrowserPath } from "./browserFinder";
import { getErrorMessage } from "./errors";
import { AppError } from "./httpReplies";

/** Lets the app choose: the browser that is found first, or the one the user's `CHROME_PATH` names. */
export const AUTO_BROWSER = "auto";
const AUTO_NAME = "Automatic";
const BROWSER_FIELD = "settings.browser";

/** A browser that a request can choose. The page never sees its path. */
type BrowserChoice = { id: string; browser: FoundBrowser };

/**
 * List the browsers on this computer with an id for each.
 * @param browsers What was found
 * @return The choices, the preferred one first. A second Chromium is "chromium-2"
 */
export function listBrowserChoices(browsers: readonly FoundBrowser[] = findBrowsers()): BrowserChoice[] {
	const counts = new Map<string, number>();
	return browsers.map((browser) => {
		const count = (counts.get(browser.kind) ?? 0) + 1;
		counts.set(browser.kind, count);
		return { id: count === 1 ? browser.kind : `${browser.kind}-${count}`, browser };
	});
}

/**
 * Get the browser a request chose. The id only picks one of those found here: a path or a program's name isn't one.
 * @param id The id
 * @param browsers What was found
 * @return The browser's name and program. It throws when there is no such browser
 */
export function chooseBrowser(id: string, browsers: readonly FoundBrowser[] = findBrowsers()): CrawlOptions["browser"] {
	if (id === AUTO_BROWSER) {
		try {
			const path = getBrowserPath(AUTO_BROWSER);
			return { name: browsers.find((browser) => browser.path === path)?.name ?? AUTO_NAME, path };
		} catch (err) {
			throw new AppError("bad-setting", getErrorMessage(err), BROWSER_FIELD);
		}
	}
	const choice = listBrowserChoices(browsers).find((other) => other.id === id);
	if (!choice) throw new AppError("bad-setting", "This browser isn't on this computer. Choose another.", BROWSER_FIELD);
	return { name: choice.browser.name, path: choice.browser.path };
}

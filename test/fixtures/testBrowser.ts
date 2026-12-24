import type { BrowserLaunchOptions, BrowserSession } from "../../src/types/browser";

import { BrowserClient } from "../../src/lib/browserClient";
import { getBrowserPath } from "../../src/lib/browserFinder";

/**
 * Start the browser installed on this computer, without a window.
 * @param options What a test needs to be different
 * @return A promise that resolves to the browser, which the test must close
 */
export async function startTestBrowser(options: Partial<BrowserLaunchOptions> = {}): Promise<BrowserSession> {
	return new BrowserClient().launch({
		browserPath: getBrowserPath("auto"),
		startUrls: [],
		isOwnUrl: () => true,
		...options,
	});
}

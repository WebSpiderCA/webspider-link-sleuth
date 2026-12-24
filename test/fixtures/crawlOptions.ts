import type { CrawlOptions } from "../../src/types/crawl";

import { getBrowserPath } from "../../src/lib/browserFinder";

/**
 * Make the settings of a crawl for a test: the program's own defaults, without a delay between requests.
 * @param startUrl Where it starts
 * @param changes What is different
 * @return The settings
 */
export function makeCrawlOptions(startUrl: string, changes: Partial<CrawlOptions> = {}): CrawlOptions {
	return {
		startUrls: [startUrl],
		depth: null,
		concurrency: 4,
		delayMs: 0,
		// The program's own: a busy computer once needed more than 20 seconds for its first page.
		timeoutMs: 30_000,
		waitMs: 0,
		maxUrls: 5000,
		include: [],
		exclude: [],
		sameDomain: false,
		ignoreRobots: false,
		ignoreHttpsErrors: false,
		blockMedia: false,
		hasWindow: false,
		browser: { name: "Test browser", path: getBrowserPath("auto") },
		lang: "en-US",
		headers: {},
		cookies: [],
		...changes,
	};
}

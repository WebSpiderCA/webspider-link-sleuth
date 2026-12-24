import type { CheckOptions } from "../../src/types/crawl";

import { getBrowserPath } from "../../src/lib/browserFinder";

/**
 * Make the settings of a check for a test: the program's own defaults, without a delay between requests.
 * @param startUrl Where it starts
 * @param outputDir The folder for its report
 * @param changes What is different
 * @return The settings
 */
export function makeCheckOptions(
	startUrl: string,
	outputDir: string,
	changes: Partial<CheckOptions> = {},
): CheckOptions {
	return {
		startUrls: [startUrl],
		outputDir,
		depth: null,
		concurrency: 4,
		delayMs: 0,
		timeoutMs: 20_000,
		waitMs: 0,
		maxUrls: 5000,
		include: [],
		exclude: [],
		sameDomain: false,
		ignoreRobots: false,
		ignoreHttpsErrors: false,
		noExternal: false,
		checkAnchors: true,
		checkMailto: false,
		blockMedia: false,
		hasWindow: false,
		browser: { name: "Test browser", path: getBrowserPath("auto") },
		lang: "en-US",
		headers: {},
		cookies: [],
		...changes,
	};
}

import type { CheckOptions } from "../../src/types/crawl";

import { makeCrawlOptions } from "./crawlOptions";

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
		...makeCrawlOptions(startUrl),
		outputDir,
		noExternal: false,
		checkAnchors: true,
		checkMailto: false,
		...changes,
	};
}

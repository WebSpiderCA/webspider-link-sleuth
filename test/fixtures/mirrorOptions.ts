import type { MirrorOptions } from "../../src/types/mirror";

import { makeCrawlOptions } from "./crawlOptions";

/**
 * Make the settings of a mirror for a test: the program's own defaults, without a delay between requests.
 * @param startUrl Where it starts
 * @param outputDir The folder for the copy
 * @param changes What is different
 * @return The settings
 */
export function makeMirrorOptions(
	startUrl: string,
	outputDir: string,
	changes: Partial<MirrorOptions> = {},
): MirrorOptions {
	return {
		...makeCrawlOptions(startUrl),
		depth: 5,
		outputDir,
		noParent: false,
		spanHosts: false,
		accept: [],
		reject: [],
		convertLinks: true,
		hostFolders: true,
		skipExisting: false,
		maxFileBytes: 100 * 1024 ** 2,
		maxTotalBytes: 5 * 1024 ** 3,
		...changes,
	};
}

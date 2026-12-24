import type { MirrorOptions, MirrorOutcome } from "../../src/types/mirror";

import { readdir } from "node:fs/promises";
import { join, sep } from "node:path";
import { vi } from "vitest";

import { MirrorProcessor } from "../../src/lib/mirrorProcessor";
import { makeMirrorOptions } from "./mirrorOptions";

/** A logger whose lines a test can look at. */
export const LOGGER = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };

type Extras = ConstructorParameters<typeof MirrorProcessor>[2];

/**
 * Mirror a site into a folder.
 * @param startUrl Where it starts
 * @param outputDir The folder
 * @param changes Settings other than the program's own
 * @param extras What cancels it, who gets its progress, and what opens files
 * @return A promise that resolves to the outcome
 */
export async function runMirror(
	startUrl: string,
	outputDir: string,
	changes: Partial<MirrorOptions> = {},
	extras: Extras = {},
): Promise<MirrorOutcome> {
	const options = makeMirrorOptions(startUrl, outputDir, changes);
	return new MirrorProcessor(LOGGER, options, extras).runMirrorAction();
}

/**
 * List the files in a folder and those below it.
 * @param folder The folder
 * @return A promise that resolves to their paths, sorted, with "/" between names
 */
export async function listFiles(folder: string): Promise<string[]> {
	const entries = await readdir(folder, { recursive: true, withFileTypes: true });
	return entries
		.filter((entry) => !entry.isDirectory())
		.map(({ parentPath, name }) =>
			join(parentPath, name)
				.slice(folder.length + 1)
				.replaceAll(sep, "/"),
		)
		.sort();
}

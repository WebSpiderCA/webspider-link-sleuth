import type { BuildOptions, Metafile } from "esbuild";

import { build } from "esbuild";

import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The repository's root. */
export const PROJECT_ROOT = fileURLToPath(new URL("../", import.meta.url));
/** The oldest Node in package.json's "engines". */
const NODE_TARGET = "node22";

/**
 * What runs in Node. `keepNames` must stay off: it wraps the functions that Playwright sends to a page in a helper that
 * isn't there, and then no page can be read. Packages stay in node_modules, where their licences are: playwright-core
 * loads files of its own by their paths, and parse5 gains nothing from being copied.
 */
const NODE_OPTIONS = {
	absWorkingDir: PROJECT_ROOT,
	bundle: true,
	platform: "node",
	target: NODE_TARGET,
	packages: "external",
	keepNames: false,
	metafile: true,
	logLevel: "warning",
} satisfies BuildOptions;

/** What is built: the files the program and the app start from. S1-11 to S1-13 add theirs. */
const BUNDLES: readonly BuildOptions[] = [
	{ ...NODE_OPTIONS, entryPoints: ["src/index.ts"], outfile: "bin/webspider.js", format: "esm" },
];

/**
 * Build everything that ships.
 * @param outRoot The folder to write to. Tests give another one
 * @return A promise that resolves to what went into each bundle. It rejects when one can't be built
 */
export async function buildBundles(outRoot = PROJECT_ROOT): Promise<Metafile[]> {
	const results = await Promise.all(
		BUNDLES.map((options) => build({ ...options, metafile: true, outfile: join(outRoot, options.outfile ?? "") })),
	);
	return results.map(({ metafile }) => metafile);
}

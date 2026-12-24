import type { BuildOptions, Metafile } from "esbuild";

import { build } from "esbuild";

import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The repository's root. */
export const PROJECT_ROOT = fileURLToPath(new URL("../", import.meta.url));
/** The oldest Node in package.json's "engines". */
const NODE_TARGET = "node22";
/** What the browsers of the last few years know. */
const PAGE_TARGET = "es2022";

/** What esbuild makes from some files, and the folder it goes to. */
type Bundle = BuildOptions & { outdir: string };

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

/** The pictures the page may show. Other files in `assets/` aren't copied. */
const PICTURE_ENDINGS = [".svg", ".png", ".ico"];
/** What runs in the user's own browser, from the app's server. */
const PAGE_OPTIONS = {
	absWorkingDir: PROJECT_ROOT,
	bundle: true,
	platform: "browser",
	target: PAGE_TARGET,
	format: "iife",
	// The page and the pictures stay as they are. The style sheet asks the server for its pictures.
	loader: Object.fromEntries([".html", ...PICTURE_ENDINGS].map((ending) => [ending, "copy" as const])),
	external: ["/assets/*"],
	logLevel: "warning",
} satisfies BuildOptions;

/** The folder of the app's page, which the program finds beside itself. */
const PAGE_DIR = "bin/app";
/** The same, for tests that show the page that was built. */
export const BUILT_PAGE_DIR = join(PROJECT_ROOT, PAGE_DIR);
/** The app's page. Until S1-12 has written it, a small one that only connects takes its place. */
const PAGE_SOURCE = existsSync(join(PROJECT_ROOT, "src/app/index.html")) ? "src/app" : "test/fixtures/appPage";

/** What is built: the files the program, the app's page and the desktop window start from. */
const BUNDLES: readonly Bundle[] = [
	{ ...NODE_OPTIONS, entryPoints: [{ in: "src/index.ts", out: "webspider" }], outdir: "bin", format: "esm" },
	...getPageBundles(PAGE_SOURCE, PAGE_DIR),
	{ ...NODE_OPTIONS, entryPoints: [{ in: "electron/main.ts", out: "desktop" }], outdir: "bin", format: "esm" },
];

/**
 * Build everything that ships.
 * @param outRoot The folder to write to. Tests give another one
 * @return A promise that resolves to what went into each bundle. It rejects when one can't be built
 */
export async function buildBundles(outRoot = PROJECT_ROOT): Promise<Metafile[]> {
	return Promise.all(BUNDLES.map((bundle) => buildBundle(bundle, outRoot)));
}

/**
 * Build a page for the app's server, as the app's own is built.
 * @param source The folder with its `index.html`, `app.ts` and `app.css`, from the repository's root
 * @param outDir The full path of the folder to write to
 * @return A promise that resolves when it is built
 */
export async function buildPage(source: string, outDir: string): Promise<void> {
	await Promise.all(getPageBundles(source, "").map((bundle) => buildBundle(bundle, outDir)));
}

/**
 * Build a bundle into a folder.
 * @param bundle The bundle
 * @param outRoot The folder that the bundle's own one is in
 * @return A promise that resolves to what went into it. It rejects when it can't be built
 */
async function buildBundle(bundle: Bundle, outRoot: string): Promise<Metafile> {
	const { metafile } = await build({ ...bundle, outdir: join(outRoot, bundle.outdir), metafile: true });
	return metafile;
}

/**
 * Get how the app's page is built. The server sends these files and no others (`appPage.ts`).
 * @param source The folder of its source
 * @param outdir The folder for the page
 * @return A bundle for the page's own files, and one that copies the pictures
 */
function getPageBundles(source: string, outdir: string): Bundle[] {
	return [
		{
			...PAGE_OPTIONS,
			entryPoints: ["index.html", "app.ts", "app.css"].map((name) => `${source}/${name}`),
			outbase: source,
			outdir,
		},
		{
			...PAGE_OPTIONS,
			entryPoints: PICTURE_ENDINGS.map((ending) => `assets/*${ending}`),
			outbase: ".",
			outdir,
		},
	];
}

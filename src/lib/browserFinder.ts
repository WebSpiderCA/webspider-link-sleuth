import type { BrowserKind, FoundBrowser } from "../types/browser";

import { chromium } from "playwright-core";

import { statSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";

/** What the search looks at. Tests replace it. */
type BrowserSearch = {
	platform: NodeJS.Platform;
	env: Readonly<Record<string, string | undefined>>;
	homeDir: string;
	/** The Chromium that Playwright downloads for its own users. It may not be there. */
	playwrightPath: string;
	isFile: (path: string) => boolean;
};

/** Browsers in the order they are tried, with their names to show. */
const BROWSER_NAMES: Readonly<Record<BrowserKind, string>> = {
	chrome: "Google Chrome",
	edge: "Microsoft Edge",
	chromium: "Chromium",
};
const BROWSER_KINDS: readonly BrowserKind[] = ["chrome", "edge", "chromium"];

/** What `--browser` accepts as a name. */
const BROWSER_ALIASES: ReadonlyMap<string, BrowserKind> = new Map<string, BrowserKind>([
	["chrome", "chrome"],
	["google", "chrome"],
	["msedge", "edge"],
	["edge", "edge"],
	["chromium", "chromium"],
]);
const AUTO_CHOICE = "auto";

/** Variables in which the user, or another tool, names the browser to use. The first one set counts. */
const PATH_VARIABLES = ["CHROME_PATH", "BROWSER_PATH"];

/** On Windows, the folders programs are installed in, and where each browser is in them. */
const WINDOWS_ROOT_VARIABLES = ["PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"];
const WINDOWS_PATHS: Readonly<Record<BrowserKind, string>> = {
	chrome: "Google\\Chrome\\Application\\chrome.exe",
	edge: "Microsoft\\Edge\\Application\\msedge.exe",
	chromium: "Chromium\\Application\\chrome.exe",
};
/** On macOS, in the computer's or the user's Applications folder. */
const MACOS_PATHS: Readonly<Record<BrowserKind, string>> = {
	chrome: "Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	edge: "Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
	chromium: "Applications/Chromium.app/Contents/MacOS/Chromium",
};
/** On Linux, what the browsers' packages install. */
const LINUX_PATHS: Readonly<Record<BrowserKind, readonly string[]>> = {
	chrome: ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/opt/google/chrome/chrome"],
	edge: ["/usr/bin/microsoft-edge", "/usr/bin/microsoft-edge-stable", "/opt/microsoft/msedge/msedge"],
	chromium: ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"],
};

/**
 * NoBrowserError says that there is no browser to use, although the user didn't choose one: the computer is the
 * problem, not the command line.
 */
export class NoBrowserError extends Error {
	/**
	 * Create the error.
	 * @param message What is wrong, and how to fix it
	 */
	public constructor(message: string) {
		super(message);
		this.name = "NoBrowserError";
	}
}

/**
 * Find the browsers installed in the usual places. A web request may choose only among these.
 * @param search What to look at
 * @return The browsers, the one to prefer first. Empty when there is none
 */
export function findBrowsers(search: BrowserSearch = getSystemSearch()): FoundBrowser[] {
	const browsers: FoundBrowser[] = [];
	for (const kind of BROWSER_KINDS) {
		const paths = new Set(getUsualPaths(kind, search));
		if (kind === "chromium" && search.playwrightPath) paths.add(search.playwrightPath);
		for (const path of paths) {
			if (search.isFile(path)) browsers.push({ kind, name: BROWSER_NAMES[kind], path });
		}
	}
	return browsers;
}

/**
 * Get the browser to start. Only for a choice the user made on the command line: it can name any program.
 * @param choice A browser's name, the path of its program, or "auto" for the best one there is
 * @param search What to look at
 * @return The path of its program
 */
export function getBrowserPath(choice: string, search: BrowserSearch = getSystemSearch()): string {
	const path = choice.trim();
	const name = path.toLowerCase() || AUTO_CHOICE;
	if (name === AUTO_CHOICE) return getAutoPath(search);

	// Names come first: a file that happens to be called "chrome" isn't what the user means.
	const kind = BROWSER_ALIASES.get(name);
	if (kind) {
		const browser = findBrowsers(search).find((found) => found.kind === kind);
		if (browser) return browser.path;
		throw new Error(`${BROWSER_NAMES[kind]} isn't installed. Choose another browser, or give its path.`);
	}
	if (search.isFile(path)) return path;
	throw new Error(`No browser found at "${path}". Use chrome, msedge, chromium, auto, or the path of its program.`);
}

/**
 * Get the browser to start when the user didn't choose one.
 * @param search What to look at
 * @return The path of its program. It throws a `NoBrowserError` when there is none
 */
function getAutoPath(search: BrowserSearch): string {
	const variable = PATH_VARIABLES.find((name) => search.env[name]?.trim());
	const path = variable && search.env[variable]?.trim();
	if (path) {
		if (search.isFile(path)) return path;
		// Without the value: nothing has checked that it is a path, and not an address with a login.
		throw new NoBrowserError(`${variable} names a browser that isn't there. Correct it, or remove it.`);
	}
	const [browser] = findBrowsers(search);
	if (browser) return browser.path;
	throw new NoBrowserError(
		"No Chrome, Edge or Chromium found. Install one, or set CHROME_PATH to the path of its program.",
	);
}

/**
 * Get where a browser is when it is installed the usual way.
 * @param kind The browser
 * @param search The system to look at
 * @return The paths, whether there is something there or not
 */
function getUsualPaths(kind: BrowserKind, search: BrowserSearch): string[] {
	if (search.platform === "win32") {
		const roots = WINDOWS_ROOT_VARIABLES.map((name) => search.env[name]).filter((root) => root !== undefined);
		return roots.map((root) => win32.join(root, WINDOWS_PATHS[kind]));
	}
	if (search.platform === "darwin") {
		return ["/", search.homeDir].map((root) => posix.join(root, MACOS_PATHS[kind]));
	}
	return [...LINUX_PATHS[kind]];
}

/** Get what the search looks at on this computer. */
function getSystemSearch(): BrowserSearch {
	return {
		platform: process.platform,
		env: process.env,
		homeDir: homedir(),
		playwrightPath: getPlaywrightPath(),
		isFile,
	};
}

/** Check whether there is a file at a path. One that can't be looked at, such as another user's, isn't. */
function isFile(path: string): boolean {
	try {
		return statSync(path).isFile();
	} catch {
		// It is missing, or the system refuses to say. No browser can be started from there.
		return false;
	}
}

/** Get where Playwright's own Chromium would be, or "" when it has none for this system. */
function getPlaywrightPath(): string {
	try {
		return chromium.executablePath();
	} catch {
		// Playwright throws on a system it has no download for.
		return "";
	}
}

import { describe, expect, it } from "vitest";

import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { findBrowsers, getBrowserPath, NoBrowserError } from "./browserFinder";

const WINDOWS_CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const WINDOWS_USER_CHROME = "C:\\Users\\me\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe";
const WINDOWS_EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const LINUX_CHROME = "/usr/bin/google-chrome";
const PLAYWRIGHT_CHROMIUM = "/cache/chromium/chrome";

type Search = NonNullable<Parameters<typeof findBrowsers>[0]>;

/** Make a computer with some files on it. */
function makeSearch(platform: NodeJS.Platform, files: string[], env: Record<string, string> = {}): Search {
	const windowsEnv = {
		PROGRAMFILES: "C:\\Program Files",
		"PROGRAMFILES(X86)": "C:\\Program Files (x86)",
		LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
	};
	return {
		platform,
		env: platform === "win32" ? { ...windowsEnv, ...env } : env,
		homeDir: "/home/me",
		playwrightPath: PLAYWRIGHT_CHROMIUM,
		isFile: (path) => files.includes(path),
	};
}

describe("findBrowsers", () => {
	it("lists what is installed, Chrome first", () => {
		expect(findBrowsers(makeSearch("win32", [WINDOWS_EDGE, WINDOWS_USER_CHROME, WINDOWS_CHROME]))).toEqual([
			{ kind: "chrome", name: "Google Chrome", path: WINDOWS_CHROME },
			{ kind: "chrome", name: "Google Chrome", path: WINDOWS_USER_CHROME },
			{ kind: "edge", name: "Microsoft Edge", path: WINDOWS_EDGE },
		]);
	});

	it("looks in the user's own Applications folder on macOS", () => {
		const path = "/home/me/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

		expect(findBrowsers(makeSearch("darwin", [path]))).toEqual([{ kind: "chrome", name: "Google Chrome", path }]);
	});

	it("lists Playwright's Chromium last", () => {
		const search = makeSearch("linux", [PLAYWRIGHT_CHROMIUM, "/snap/bin/chromium", LINUX_CHROME]);

		expect(findBrowsers(search).map((browser) => browser.path)).toEqual([
			LINUX_CHROME,
			"/snap/bin/chromium",
			PLAYWRIGHT_CHROMIUM,
		]);
	});

	it("gives an empty list when there is none", () => {
		expect(findBrowsers(makeSearch("linux", []))).toEqual([]);
	});
});

describe("getBrowserPath", () => {
	it("finds a browser by its name, in any letter case", () => {
		const search = makeSearch("win32", [WINDOWS_CHROME, WINDOWS_EDGE]);

		expect(getBrowserPath("chrome", search)).toBe(WINDOWS_CHROME);
		expect(getBrowserPath("Google", search)).toBe(WINDOWS_CHROME);
		expect(getBrowserPath("msedge", search)).toBe(WINDOWS_EDGE);
		expect(getBrowserPath(" Edge ", search)).toBe(WINDOWS_EDGE);
	});

	it("prefers a browser's name to a file with that name", () => {
		expect(getBrowserPath("chrome", makeSearch("linux", ["chrome", LINUX_CHROME]))).toBe(LINUX_CHROME);
	});

	it("takes the path of a program, without the spaces around it", () => {
		const search = makeSearch("linux", ["/opt/my browser"], { CHROME_PATH: "/opt/my browser " });

		expect(getBrowserPath("/opt/my browser", search)).toBe("/opt/my browser");
		expect(getBrowserPath(" /opt/my browser ", search)).toBe("/opt/my browser");
		expect(getBrowserPath("auto", search)).toBe("/opt/my browser");
	});

	it("takes a path that can't be looked at for a missing one", () => {
		// Linux says that a file isn't a folder; every system refuses a zero character.
		const paths = [join(fileURLToPath(import.meta.url), "chrome"), "chrome\0"];

		for (const path of paths) expect(() => getBrowserPath(path)).toThrow("No browser found at");
	});

	it("says so when the chosen browser isn't there", () => {
		const search = makeSearch("linux", [LINUX_CHROME]);

		expect(() => getBrowserPath("msedge", search)).toThrow("Microsoft Edge isn't installed");
		expect(() => getBrowserPath("/opt/none", search)).toThrow('No browser found at "/opt/none"');
	});

	it("chooses the one the environment names, or else the first installed", () => {
		const files = [LINUX_CHROME, "/opt/a", "/opt/b"];

		expect(getBrowserPath("auto", makeSearch("linux", files))).toBe(LINUX_CHROME);
		expect(getBrowserPath("", makeSearch("linux", files))).toBe(LINUX_CHROME);
		expect(getBrowserPath("auto", makeSearch("linux", files, { BROWSER_PATH: "/opt/b" }))).toBe("/opt/b");
		expect(getBrowserPath("auto", makeSearch("linux", files, { CHROME_PATH: "/opt/a", BROWSER_PATH: "/opt/b" }))).toBe(
			"/opt/a",
		);
	});

	it("doesn't quietly use another browser when the environment names a missing one", () => {
		const search = makeSearch("linux", [LINUX_CHROME], { CHROME_PATH: "ann:s3cret@h" });

		// The value isn't repeated: it can be anything, also a login.
		expect(() => getBrowserPath("auto", search)).toThrow(
			/^CHROME_PATH names a browser that isn't there\. Correct it, or remove it\.$/,
		);
	});

	it("says so when no browser is installed", () => {
		expect(() => getBrowserPath("auto", makeSearch("linux", []))).toThrow("No Chrome, Edge or Chromium found");
	});

	it("tells a computer without a browser from a wrong choice", () => {
		const search = makeSearch("linux", []);

		expect(() => getBrowserPath("auto", search)).toThrow(NoBrowserError);
		for (const choice of ["chrome", "/opt/none"]) {
			expect(() => getBrowserPath(choice, search)).not.toThrow(NoBrowserError);
			expect(() => getBrowserPath(choice, search)).toThrow();
		}
	});
});

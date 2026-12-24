import type { FoundBrowser } from "../types/browser";

import { afterEach, describe, expect, it, vi } from "vitest";

import { chooseBrowser, listBrowserChoices } from "./browserChoice";

const CHROME: FoundBrowser = { kind: "chrome", name: "Google Chrome", path: "/opt/chrome" };
const CHROMIUM: FoundBrowser = { kind: "chromium", name: "Chromium", path: "/opt/chromium" };
const SECOND: FoundBrowser = { kind: "chromium", name: "Chromium", path: "/snap/chromium" };
const FOUND = [CHROME, CHROMIUM, SECOND];

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("listBrowserChoices", () => {
	it("gives each browser an id of its own", () => {
		expect(listBrowserChoices(FOUND).map(({ id }) => id)).toEqual(["chrome", "chromium", "chromium-2"]);
	});
});

describe("chooseBrowser", () => {
	it("finds the browser of an id", () => {
		expect(chooseBrowser("chrome", FOUND)).toEqual({ name: "Google Chrome", path: "/opt/chrome" });
		expect(chooseBrowser("chromium-2", FOUND)).toEqual({ name: "Chromium", path: "/snap/chromium" });
	});

	it.each([process.execPath, "/opt/chrome", "Google Chrome", "msedge", "edge", "", "constructor", "--no-sandbox"])(
		"never takes %j for a browser: it isn't an id of one that was found",
		(id) => {
			expect(() => chooseBrowser(id, FOUND)).toThrow("isn't on this computer");
		},
	);

	it("chooses by itself for auto, and says what is wrong when it can't", () => {
		vi.stubEnv("CHROME_PATH", process.execPath);
		expect(chooseBrowser("auto", FOUND)).toEqual({ name: "Automatic", path: process.execPath });
		vi.stubEnv("CHROME_PATH", "/no/such/browser");
		expect(() => chooseBrowser("auto", FOUND)).toThrow("CHROME_PATH");
	});
});

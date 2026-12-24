import type { Browser } from "playwright-core";

import { chromium } from "playwright-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fileURLToPath } from "node:url";

import { BrowserClient } from "./browserClient";

// Starting and closing a real browser is tested in test/e2e/browserClient.test.ts.

/** A browser that isn't there. */
const OPTIONS = { browserPath: "/no/such/browser", startUrls: [], isOwnUrl: () => true };

afterEach(() => {
	vi.restoreAllMocks();
});

describe("BrowserClient.launch", () => {
	it("says which browser didn't start, in one line", async () => {
		const launching = new BrowserClient().launch(OPTIONS);

		await expect(launching).rejects.toThrow(/^The browser "\/no\/such\/browser" didn't start: .+$/);
	});

	it("explains a browser that can't use its sandbox", async () => {
		vi.spyOn(chromium, "launch").mockRejectedValue(
			new Error("Target closed\nBrowser logs:\nRunning as root without --no-sandbox is not supported."),
		);

		await expect(new BrowserClient().launch(OPTIONS)).rejects.toThrow("don't run this as root");
	});

	it("gives the first error when the browser doesn't close after it either", async () => {
		const browser = {
			version: () => "158.0.0.0",
			newContext: () => Promise.reject(new Error("no context")),
			close: () => Promise.reject(new Error("not closed")),
		} as unknown as Browser;
		vi.spyOn(chromium, "launch").mockResolvedValue(browser);

		await expect(new BrowserClient().launch(OPTIONS)).rejects.toThrow("no context");
	});

	it("starts nothing when an option is wrong or the crawl is cancelled", async () => {
		const launch = vi.spyOn(chromium, "launch");
		const launchWithProfile = vi.spyOn(chromium, "launchPersistentContext");
		const client = new BrowserClient();
		const thisFile = fileURLToPath(import.meta.url);
		const signal = AbortSignal.abort(new Error("stopped"));

		await expect(client.launch({ ...OPTIONS, headers: { Cookie: "a=b" } })).rejects.toThrow("Use --cookie");
		await expect(client.launch({ ...OPTIONS, profileDir: thisFile })).rejects.toThrow("is a file");
		await expect(client.launch({ ...OPTIONS, signal })).rejects.toThrow("stopped");
		expect(launch).not.toHaveBeenCalled();
		expect(launchWithProfile).not.toHaveBeenCalled();
	});
});

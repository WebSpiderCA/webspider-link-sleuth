import type { HttpRequest } from "./httpClient";
import type { PagePool } from "./pagePool";

import { describe, expect, it } from "vitest";

import { BrowserError, PageClient } from "./pageClient";

// Requests in a real browser are tested in test/e2e/pageClient.test.ts. This is what happens when it fails.

const REQUEST: HttpRequest = { url: new URL("https://site.test/a"), method: "GET", headers: {}, timeoutMs: 1000 };

/** Make a pool that fails, before or after it has opened a page. */
function makePool(error: Error, isOpened: boolean): PagePool {
	const page = { context: () => ({ newCDPSession: () => Promise.reject(error) }) };
	const run = async (task: (openPage: unknown) => Promise<unknown>): Promise<unknown> => {
		if (isOpened) return task(page);
		throw error;
	};
	return { run } as unknown as PagePool;
}

describe("PageClient", () => {
	it("says that the browser failed when no page opens, or when it is gone", async () => {
		const failed = makePool(new Error("The browser didn't open a page."), false);
		const gone = makePool(new Error("browserContext.newCDPSession: Target closed"), true);

		await expect(
			new PageClient(failed, { isBrowserRunning: () => true }).request(REQUEST, async () => {}),
		).rejects.toThrow(BrowserError);
		await expect(
			new PageClient(gone, { isBrowserRunning: () => false }).request(REQUEST, async () => {}),
		).rejects.toThrow(BrowserError);
	});

	it("rejects with the reason when the crawl is cancelled", async () => {
		const pool = makePool(new Error("Target closed"), true);
		const signal = AbortSignal.abort(new Error("stopped"));

		await expect(
			new PageClient(pool, { isBrowserRunning: () => true, signal }).request(REQUEST, async () => {}),
		).rejects.toThrow("stopped");
	});
});

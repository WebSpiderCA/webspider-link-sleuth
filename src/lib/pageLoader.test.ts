import type { Page } from "playwright-core";

import { describe, expect, it } from "vitest";

import { loadPage } from "./pageLoader";

// What pages do is tested in a real Chrome: test/e2e/pageLoader.test.ts.

/** Make a stand-in page whose address doesn't open. */
function makeFailingPage(message: string): Page {
	return {
		on: () => undefined,
		goto: async () => {
			throw new Error(message);
		},
	} as unknown as Page;
}

describe("loadPage", () => {
	it("fails when there was no answer", async () => {
		const refused = makeFailingPage("page.goto: net::ERR_CONNECTION_REFUSED");
		const aborted = makeFailingPage("page.goto: net::ERR_ABORTED");

		await expect(loadPage(refused, "http://a.test/", { timeoutMs: 1000 })).rejects.toThrow("CONNECTION_REFUSED");
		await expect(loadPage(aborted, "http://a.test/", { timeoutMs: 1000 })).rejects.toThrow("ERR_ABORTED");
	});

	it("fails with the reason when the crawl is cancelled", async () => {
		const signal = AbortSignal.abort(new Error("stopped"));
		const page = makeFailingPage("page.goto: The operation was aborted");

		await expect(loadPage(page, "http://a.test/", { timeoutMs: 1000, signal })).rejects.toThrow("stopped");
	});
});

import type { CrawlOptions } from "../types/crawl";

import { describe, expect, it, vi } from "vitest";

import { BrowserClient } from "./browserClient";
import { parseCrawlScope } from "./crawlScope";
import { startCrawl } from "./crawlSession";

// A started session is tested in test/e2e/crawlSession.test.ts.

const LOGGER = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
const OPTIONS: CrawlOptions = {
	startUrls: ["https://me:word@site.test/"],
	depth: null,
	concurrency: 4,
	delayMs: 100,
	timeoutMs: 1000,
	waitMs: 0,
	maxUrls: 100,
	include: [],
	exclude: [],
	sameDomain: false,
	ignoreRobots: false,
	ignoreHttpsErrors: false,
	blockMedia: false,
	hasWindow: false,
	browser: { name: "None", path: "/no/such/browser" },
	lang: "en-US",
	headers: {},
	cookies: [],
};

/** Start a crawl with a browser that isn't there. */
function start(changes: Partial<CrawlOptions> = {}, signal?: AbortSignal): ReturnType<typeof startCrawl> {
	return startCrawl(parseCrawlScope(OPTIONS), { ...OPTIONS, ...changes }, LOGGER, signal);
}

describe("startCrawl", () => {
	it.each([
		["a header's value", { headers: { "x-key": "secret\nvalue" } }, '"x-key"'],
		["a header's name", { headers: { "x key": "secret" } }, '"x key"'],
		["the user agent", { userAgent: "secret\u0100" }, '"user-agent"'],
	])("refuses %s that can't be sent, without showing it", async (_name, changes, shown) => {
		const starting = start(changes);

		await expect(starting).rejects.toThrow(`The header ${shown} can't be sent`);
		await expect(starting).rejects.toThrow(/^(?!.*secret)/);
	});

	it("gives the browser the site's login, but no address with it", async () => {
		const launch = vi.spyOn(BrowserClient.prototype, "launch");
		await expect(start()).rejects.toThrow("didn't start");
		const [options] = launch.mock.calls[0];

		expect(options.login).toEqual({ origin: "https://site.test", username: "me", password: "word" });
		expect(options.startUrls.map(String)).toEqual(["https://site.test/"]);
	});

	it("rejects with the reason when it is cancelled before the browser is there", async () => {
		await expect(start({}, AbortSignal.abort(new Error("stopped")))).rejects.toThrow("stopped");
	});
});

import type { PageLoad } from "../types/browser";
import type { RobotsFetch } from "../types/robots";
import type * as PageLoaderModule from "./pageLoader";
import type { Page } from "playwright-core";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { EventEmitter } from "node:events";

import { LostPageError, loadPage } from "./pageLoader";
import { PagePool } from "./pagePool";
import { PageVisitor } from "./pageVisitor";
import { RobotsChecker } from "./robotsChecker";
import { SiteAccess } from "./siteAccess";
import { SiteDelay } from "./siteDelay";

vi.mock("./pageLoader", async (importOriginal) => ({
	...(await importOriginal<typeof PageLoaderModule>()),
	loadPage: vi.fn(),
}));

// The same with real pages is tested in test/e2e/crawlSession.test.ts.

const URL_A = new URL("https://site.test/a");
const LOGGER = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
const load = vi.mocked(loadPage);

let openedCount: number;
let isRunning: boolean;
let waits: number[];
/** The time that `makeVisitor` works with. */
let now: number;

beforeEach(() => {
	vi.clearAllMocks();
	load.mockReset();
	openedCount = 0;
	isRunning = true;
	waits = [];
	now = 0;
});

/** Make a visitor with stand-in pages and a robots.txt. */
function makeVisitor(robotsTxt = "", signal?: AbortSignal): PageVisitor {
	const wait = async (ms: number): Promise<void> => {
		await new Promise((resolve) => setImmediate(resolve));
		waits.push(ms);
		now += ms;
	};
	const getNow = (): number => now;
	const context = {
		newPage: async () => {
			openedCount++;
			const page = Object.assign(new EventEmitter(), { close: async () => {} });
			return page as unknown as Page;
		},
	};
	const siteDelay = new SiteDelay(100, { getNow, sleep: wait });
	let robotsCount = 0;
	const fetchRobots: RobotsFetch = async () => {
		if (robotsTxt === "down") throw new Error("refused");
		if (robotsTxt === "closing") {
			// Playwright knows it a moment after the last try has failed.
			if (++robotsCount === 2) setImmediate(() => (isRunning = false));
			throw new Error("browserContext.cookies: Target page, context or browser has been closed");
		}
		return { status: 200, location: null, body: new TextEncoder().encode(robotsTxt) };
	};
	return new PageVisitor(
		{
			pool: new PagePool(context, 1),
			access: new SiteAccess(siteDelay, LOGGER, () => true, { getNow }),
			siteDelay,
			robots: new RobotsChecker(fetchRobots, { sleep: wait }),
			logger: LOGGER,
			isBrowserRunning: () => isRunning,
		},
		{ timeoutMs: 1000, waitMs: 0, delayMs: 100, signal, sleep: wait },
	);
}

/** Make what a loaded page gave. */
function makeLoad(status = 200, headers: Record<string, string> = {}): PageLoad {
	return { status, headers, finalUrl: URL_A.href } as unknown as PageLoad;
}

describe("PageVisitor.visit", () => {
	it("opens a page and gives what was read of it", async () => {
		load.mockResolvedValue(makeLoad());
		const visit = await makeVisitor().visit(URL_A, async (_page, { status }) => status + 1);

		expect(visit).toMatchObject({ load: { status: 200 }, content: 201 });
		expect(load).toHaveBeenCalledWith(expect.anything(), URL_A.href, expect.objectContaining({ timeoutMs: 1000 }));
	});

	it("tries a dropped connection once more, in a new page", async () => {
		load.mockRejectedValueOnce(new Error("page.goto: net::ERR_CONNECTION_RESET at https://site.test/a"));
		load.mockResolvedValue(makeLoad());

		expect(await makeVisitor().visit(URL_A, async () => "read")).toMatchObject({ content: "read" });
		expect(openedCount).toBe(2);
		expect(waits).toEqual([1000]);
	});

	it("counts the site's delay from when the browser asks for the page", async () => {
		const visitor = makeVisitor();
		load.mockImplementation(async (page) => {
			const browser = page as unknown as EventEmitter;
			now += 40;
			browser.emit("request");
			now += 10;
			// What the page uses doesn't count.
			browser.emit("request");
			return makeLoad();
		});
		await visitor.visit(URL_A, async () => "");
		await visitor.visit(URL_A, async () => "");

		expect(waits).toEqual([90]);
	});

	it("shows each page before it opens anything", async () => {
		load.mockRejectedValueOnce(new Error("page.goto: net::ERR_CONNECTION_RESET"));
		load.mockResolvedValue(makeLoad());
		const callCounts: number[] = [];

		await makeVisitor().visit(
			URL_A,
			async () => "read",
			() => callCounts.push(load.mock.calls.length),
		);
		expect(callCounts).toEqual([0, 1]);
	});

	it.each([
		["a connection dropped twice", "net::ERR_EMPTY_RESPONSE", 2],
		["a host that refuses", "net::ERR_CONNECTION_REFUSED", 1],
		["a page that takes too long", "Timeout 1000ms exceeded.", 1],
	])("gives the reason for %s", async (_name, error, count) => {
		load.mockRejectedValue(new Error(`page.goto: ${error}`));

		expect(await makeVisitor().visit(URL_A, async () => "")).toMatchObject({ load: null, error, isLost: false });
		expect(openedCount).toBe(count);
	});

	it("tells a page that sent the browser on to nowhere", async () => {
		load.mockRejectedValue(new LostPageError("gone"));

		expect(await makeVisitor().visit(URL_A, async () => "")).toMatchObject({ load: null, isLost: true });
	});

	it("waits as long as the site asks after too many requests, and reads only the page that comes then", async () => {
		load.mockResolvedValueOnce(makeLoad(429, { "retry-after": "9" })).mockResolvedValue(makeLoad());
		const read = vi.fn(async () => "read");

		expect(await makeVisitor().visit(URL_A, read)).toMatchObject({ load: { status: 200 } });
		expect(read).toHaveBeenCalledTimes(1);
		// The wait before any second try, and the rest of the pause.
		expect(waits).toEqual([1000, 8000]);
	});

	it("gives the 429 when it comes again, or when the site asks for a long time", async () => {
		load.mockResolvedValue(makeLoad(429));
		expect(await makeVisitor().visit(URL_A, async () => "")).toMatchObject({ load: { status: 429 } });
		expect(load).toHaveBeenCalledTimes(2);

		load.mockClear();
		load.mockResolvedValue(makeLoad(429, { "retry-after": "3600" }));
		await makeVisitor().visit(URL_A, async () => "");
		expect(load).toHaveBeenCalledTimes(1);
	});

	it("rejects when the browser is gone, instead of blaming the page", async () => {
		isRunning = false;
		load.mockRejectedValue(new Error("Target closed"));

		await expect(makeVisitor().visit(URL_A, async () => "")).rejects.toThrow("Target closed");
	});

	it("rejects without the page's address, which can hold a secret", async () => {
		isRunning = false;
		load.mockRejectedValue(new Error("page.goto: net::ERR_ABORTED at https://site.test/a?ticket=77"));

		await expect(makeVisitor().visit(URL_A, async () => "")).rejects.toThrow(/^net::ERR_ABORTED$/);
	});

	it("gives a browser that is closing the time to be gone", async () => {
		load.mockRejectedValue(new Error("page.goto: net::ERR_ABORTED"));
		const visitor = makeVisitor();
		expect(await visitor.visit(URL_A, async () => "")).toMatchObject({ load: null, error: "net::ERR_ABORTED" });

		load.mockImplementation(async () => {
			// Playwright knows it a moment after the page's own failure.
			setImmediate(() => (isRunning = false));
			throw new Error("page.goto: net::ERR_ABORTED");
		});
		await expect(visitor.visit(URL_A, async () => "")).rejects.toThrow("ERR_ABORTED");
	});

	it("rejects with the reason when the crawl is cancelled", async () => {
		const controller = new AbortController();
		load.mockImplementation(async () => {
			controller.abort(new Error("stopped"));
			throw new Error("Timeout");
		});

		await expect(makeVisitor("", controller.signal).visit(URL_A, async () => "")).rejects.toThrow("stopped");
	});
});

describe("PageVisitor.checkRobots", () => {
	it("asks robots.txt, but lets a start address through", async () => {
		const visitor = makeVisitor("User-agent: *\nDisallow: /a");

		expect(await visitor.checkRobots(URL_A)).toEqual({ isAllowed: false, reason: "rule" });
		expect(await visitor.checkRobots(URL_A, true)).toEqual({ isAllowed: true });
	});

	it("keeps to the crawl delay from then on, and says so once", async () => {
		const visitor = makeVisitor("User-agent: *\nCrawl-delay: 7");
		load.mockResolvedValue(makeLoad());
		for (const isStart of [true, false]) {
			await visitor.checkRobots(URL_A, isStart);
			await visitor.visit(URL_A, async () => "");
		}

		expect(waits).toEqual([7000]);
		expect(LOGGER.info).toHaveBeenCalledTimes(1);
		expect(LOGGER.info).toHaveBeenCalledWith(expect.stringContaining("asks for 7.00s between two requests"));
	});

	it("warns once when a site's robots.txt can't be read", async () => {
		const visitor = makeVisitor("down");

		expect(await visitor.checkRobots(URL_A)).toMatchObject({ isAllowed: false, reason: "unreachable", status: null });
		await visitor.checkRobots(URL_A);
		expect(LOGGER.warn).toHaveBeenCalledTimes(1);
	});

	it.each(["down", "closing"])("rejects when the browser is gone, instead of blaming the site (%s)", async (how) => {
		isRunning = how === "closing";
		const visitor = makeVisitor(how);

		await expect(visitor.checkRobots(URL_A)).rejects.toThrow("robots.txt couldn't be read");
		await expect(visitor.checkRobots(URL_A, true)).rejects.toThrow("robots.txt couldn't be read");
		expect(LOGGER.warn).not.toHaveBeenCalled();
	});
});

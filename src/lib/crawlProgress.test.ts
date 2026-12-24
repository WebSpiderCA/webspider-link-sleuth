import type { CrawlEvent } from "../types/crawl";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CrawlReporter } from "./crawlProgress";

const LOGGER = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
const RESULT = { url: "https://site.test/", kind: "page" as const, httpStatus: 404, problem: "HTTP 404" };

beforeEach(() => {
	vi.useFakeTimers();
	LOGGER.warn.mockClear();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("CrawlReporter", () => {
	it("tells phases and results at once, and the counts at most four times a second", () => {
		const events: CrawlEvent[] = [];
		const reporter = new CrawlReporter(LOGGER, (event) => events.push(event));
		reporter.setPhase("crawling");
		for (let i = 0; i < 100; i++) {
			reporter.addFound();
			vi.advanceTimersByTime(10);
		}
		reporter.addResult({ ...RESULT, status: "broken" });

		expect(events[0]).toEqual({ type: "phase", phase: "crawling" });
		expect(events.at(-1)).toEqual({ type: "result", ...RESULT, status: "broken" });
		expect(events.filter(({ type }) => type === "progress").length).toBeLessThanOrEqual(4);
	});

	it("ends with all the counts, and says nothing after that", () => {
		const events: CrawlEvent[] = [];
		const reporter = new CrawlReporter(LOGGER, (event) => events.push(event));
		for (let i = 0; i < 4; i++) reporter.addFound();
		reporter.addPageRead();
		reporter.addResult({ ...RESULT, status: "broken" });
		reporter.addResult({ ...RESULT, status: "blocked" });
		reporter.addResult({ ...RESULT, status: "ok" });
		reporter.takeBackResult("broken");
		reporter.finish();

		expect(events.at(-1)).toEqual({ type: "progress", found: 4, finished: 2, broken: 0, blocked: 1, pagesRead: 1 });
		const { length } = events;
		vi.advanceTimersByTime(1000);
		expect(events).toHaveLength(length);
	});

	it("goes on when the listener fails, and says so once", () => {
		const reporter = new CrawlReporter(LOGGER, () => {
			throw new Error("window closed");
		});
		reporter.setPhase("starting");
		reporter.setPhase("crawling");

		expect(LOGGER.warn).toHaveBeenCalledTimes(1);
		expect(LOGGER.warn).toHaveBeenCalledWith(expect.stringContaining("window closed"));
	});

	it("needs no listener", () => {
		const reporter = new CrawlReporter(LOGGER);
		reporter.addFound();
		reporter.finish();

		expect(vi.getTimerCount()).toBe(0);
	});
});

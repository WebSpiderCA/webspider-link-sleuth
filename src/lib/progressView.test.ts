import type { ProgressMode } from "./progressView";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getProgressMode, ProgressView } from "./progressView";

const COUNTS = { type: "progress", found: 40, finished: 12, broken: 2, blocked: 1, pagesRead: 5 } as const;
const CLEAR = "\r\x1b[K";

let written: string[];

beforeEach(() => {
	vi.useFakeTimers();
	written = [];
});

afterEach(() => {
	vi.useRealTimers();
});

/** Make a view whose output goes to `written`. */
function makeView(mode: ProgressMode, columns?: number): ProgressView {
	return new ProgressView(
		{ write: (text: string | Uint8Array) => written.push(String(text)) > 0, columns },
		"check",
		mode,
	);
}

describe("getProgressMode", () => {
	it("changes a line only in a terminal that can", () => {
		const terminal = { write: () => true, isTTY: true };

		expect(getProgressMode(terminal, false, {})).toBe("live");
		expect(getProgressMode({ write: () => true }, false, {})).toBe("plain");
		expect(getProgressMode(terminal, false, { CI: "true" })).toBe("plain");
		expect(getProgressMode(terminal, false, { TERM: "dumb" })).toBe("plain");
		expect(getProgressMode(terminal, true, {})).toBe("off");
	});
});

describe("ProgressView", () => {
	it("keeps one line up to date in a terminal", () => {
		const view = makeView("live");
		view.showEvent({ type: "phase", phase: "crawling" });
		view.showEvent(COUNTS);
		vi.advanceTimersByTime(61_000);

		expect(written[0]).toBe(`${CLEAR}Checking...`);
		expect(written[1]).toBe(`${CLEAR}Checking: 12 of 40 addresses, 5 pages read, 2 broken, 1 blocked, 0s`);
		expect(written.at(-1)).toContain("1 blocked, 1m 1s");
		expect(written.join("")).not.toContain("\n");
	});

	it("cuts the line to the terminal's width", () => {
		makeView("live", 10).showEvent({ type: "phase", phase: "starting" });

		expect(written).toEqual([`${CLEAR}Starting `]);
	});

	it("wipes the line at the end, and stops its clock", () => {
		const view = makeView("live");
		view.showEvent({ type: "phase", phase: "crawling" });
		view.close();
		vi.advanceTimersByTime(5000);
		view.showEvent(COUNTS);

		expect(written.at(-1)).toBe(CLEAR);
		expect(written).toHaveLength(2);
	});

	it("writes a line of its own now and then when it isn't a terminal", () => {
		const view = makeView("plain");
		view.showEvent({ type: "phase", phase: "crawling" });
		for (let count = 0; count < 100; count++) {
			vi.advanceTimersByTime(250);
			view.showEvent(COUNTS);
		}
		view.close();

		expect(written).toEqual([
			"Checking...\n",
			"Checking: 12 of 40 addresses, 5 pages read, 2 broken, 1 blocked, 10s\n",
			"Checking: 12 of 40 addresses, 5 pages read, 2 broken, 1 blocked, 20s\n",
		]);
	});

	it("goes on writing lines while nothing happens, when it isn't a terminal", () => {
		const view = makeView("plain");
		view.showEvent({ type: "phase", phase: "starting" });
		vi.advanceTimersByTime(9000);
		view.showEvent({ type: "phase", phase: "crawling" });
		vi.advanceTimersByTime(30_000);
		view.close();
		vi.advanceTimersByTime(30_000);

		expect(written).toEqual([
			"Starting the browser...\n",
			"Checking...\n",
			"Checking... 19s\n",
			"Checking... 29s\n",
			"Checking... 39s\n",
		]);
	});

	it("says one and several properly", () => {
		const view = makeView("live");
		view.showEvent({ type: "phase", phase: "crawling" });
		view.showEvent({ type: "progress", found: 1, finished: 1, broken: 0, blocked: 0, pagesRead: 1 });

		expect(written.at(-1)).toBe(`${CLEAR}Checking: 1 of 1 address, 1 page read, 0 broken, 0 blocked, 0s`);
	});

	it("writes nothing when it is off, and never shows an address", () => {
		makeView("off").showEvent({ type: "phase", phase: "crawling" });
		makeView("live").showEvent({
			type: "result",
			url: "https://example.com/?token=s3cret",
			status: "ok",
			kind: "page",
			httpStatus: 200,
			problem: "",
		});

		expect(written).toEqual([]);
	});

	it("keeps messages off the live line", () => {
		const view = makeView("live");
		const log = (message: string): void => void written.push(`${message}\n`);
		const logger = view.wrapLogger({ info: log, debug: log, warn: log, error: log });
		logger.info("Before");
		view.showEvent({ type: "phase", phase: "crawling" });
		logger.warn("Meanwhile");

		expect(written).toEqual(["Before\n", `${CLEAR}Checking...`, CLEAR, "Meanwhile\n", `${CLEAR}Checking...`]);
	});
});

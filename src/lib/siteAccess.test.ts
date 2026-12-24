import type { Logger } from "../types/logger";
import type { Mock } from "vitest";

import { describe, expect, it, vi } from "vitest";

import { sleep } from "./cancel";
import { SiteAccess } from "./siteAccess";
import { SiteDelay } from "./siteDelay";

const OWN = new URL("https://site.test/a");
const OTHER = new URL("https://other.test/a");

/** The access of a test, with its log and its clock. */
type TestAccess = {
	access: SiteAccess;
	logger: Record<keyof Logger, Mock>;
	/** Make several requests, and get when each started. */
	getStarts: (url: URL, count: number) => Promise<number[]>;
	/** Let time pass. */
	pass: (ms: number) => void;
};

/** Make the access for a crawl of site.test, with a clock that moves only when something waits. */
function makeAccess(signal?: AbortSignal): TestAccess {
	let now = 0;
	const getNow = (): number => now;
	const siteDelay = new SiteDelay(0, {
		getNow,
		sleep: async (ms) => {
			await sleep(0);
			now += ms;
		},
	});
	const logger = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
	const isOwnUrl = (url: URL): boolean => url.hostname === OWN.hostname;
	const access = new SiteAccess(siteDelay, logger, isOwnUrl, { getNow, signal });
	const getStarts = async (url: URL, count: number): Promise<number[]> => {
		const starts: number[] = [];
		await Promise.all(Array.from({ length: count }, () => access.run(url, async () => starts.push(now))));
		return starts;
	};
	const pass = (ms: number): void => void (now += ms);
	return { access, logger, getStarts, pass };
}

describe("SiteAccess", () => {
	it.each([
		[OTHER, 2],
		[OWN, 5],
	])("limits the requests at once to another host only: %s", async (url, expected) => {
		const { access } = makeAccess();
		let running = 0;
		let most = 0;
		const request = async (): Promise<void> => {
			most = Math.max(most, ++running);
			await sleep(5);
			running--;
		};
		await Promise.all([1, 2, 3, 4, 5].map(() => access.run(url, request)));

		expect(most).toBe(expected);
	});

	it("gives what the request gives, its failure too, and then lets the next one go", async () => {
		const { access } = makeAccess();
		const failing = Promise.all([1, 2, 3].map(() => access.run(OTHER, () => Promise.reject(new Error("no")))));

		await expect(failing).rejects.toThrow("no");
		expect(await access.run(OTHER, async () => "yes")).toBe("yes");
	});

	it.each([
		["as long as it asks, in seconds", { "retry-after": "20" }, 20_000],
		[
			"until the time it gives, by its own clock",
			{ "retry-after": "Fri, 01 Jan 2027 00:00:30 GMT", date: "Fri, 01 Jan 2027 00:00:00 GMT" },
			30_000,
		],
		["for five seconds when it doesn't say", {}, 5000],
		["for a second when it asks for nothing", { "retry-after": "0" }, 1000],
		["for a second when the time is over", { "retry-after": "Fri, 01 Jan 2016 00:00:00 GMT" }, 1000],
		["for five seconds when it can't be read", { "retry-after": "soon" }, 5000],
	])("leaves a host alone %s", async (_name, headers, pauseMs) => {
		const { access, getStarts, logger } = makeAccess();

		expect(access.pauseAfterRefusal(OTHER, headers as Record<string, string>)).toBe(true);
		// After the pause, at most one a second.
		expect(await getStarts(OTHER, 2)).toEqual([pauseMs, pauseMs + 1000]);
		expect(logger.info).toHaveBeenCalledTimes(1);
	});

	it("doesn't wait for a host that asks for more than a minute, or again and again", async () => {
		const { access, pass } = makeAccess();

		expect(access.pauseAfterRefusal(OTHER, { "retry-after": "61" })).toBe(false);
		const answers = [1, 2, 3, 4].map(() => {
			pass(10_000);
			return access.pauseAfterRefusal(OTHER, {});
		});
		expect(answers).toEqual([true, true, true, false]);
		expect(access.pauseAfterRefusal(OWN, {})).toBe(true);
	});

	it("counts answers that come together as one", () => {
		const { access, logger } = makeAccess();
		const answers = [1, 2, 3, 4, 5, 6].map(() => access.pauseAfterRefusal(OTHER, {}));

		expect(answers).toEqual([true, true, true, true, true, true]);
		expect(logger.info).toHaveBeenCalledTimes(1);
	});

	it("ends the wait for a place when the crawl is cancelled", async () => {
		const controller = new AbortController();
		const { access } = makeAccess(controller.signal);
		const running = [1, 2].map(() => access.run(OTHER, () => sleep(20)));
		const waiting = access.run(OTHER, async () => "never");
		controller.abort(new Error("stopped"));

		await expect(waiting).rejects.toThrow("stopped");
		await Promise.all(running);
	});
});

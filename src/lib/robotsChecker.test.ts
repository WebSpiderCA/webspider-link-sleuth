import type { Mock } from "vitest";

import type { RobotsFetch, RobotsResponse } from "../types/robots";

import { describe, expect, it, vi } from "vitest";

import { BrowserError } from "./pageClient";
import { RobotsChecker } from "./robotsChecker";

const SITE = "https://site.test";
const ROBOTS = `${SITE}/robots.txt`;
const PAGE = new URL("/private/page", SITE);
const BLOCK_ALL = "User-agent: *\nDisallow: /";
/** The size limit from RFC 9309, section 2.5. */
const LIMIT_BYTES = 500 * 1024;

/**
 * Build an answer to a robots.txt request.
 * @param status HTTP status
 * @param text The body
 * @param location The `Location` header
 * @return The answer
 */
function makeResponse(status: number, text = "", location: string | null = null): RobotsResponse {
	return { status, location, body: new TextEncoder().encode(text) };
}

/**
 * Build a fetch that answers from a list. An address that isn't listed gives no answer at all.
 * @param answers Address to answer
 * @return The fetch, which records its calls
 */
function makeFetch(answers: Record<string, RobotsResponse>): Mock<RobotsFetch> {
	return vi.fn(async (url: string): Promise<RobotsResponse> => {
		const answer = answers[url];
		if (!answer) throw new Error("connection refused");
		return answer;
	});
}

/**
 * Build a sleep that doesn't wait.
 * @return The sleep, which records its calls
 */
function makeSleep(): Mock<() => Promise<void>> {
	return vi.fn(async (): Promise<void> => {});
}

describe("RobotsChecker", () => {
	it("applies the rules and crawl delay of the address's origin", async () => {
		const fetchRobots = makeFetch({
			[ROBOTS]: makeResponse(200, "User-agent: *\nDisallow: /private\nCrawl-delay: 3"),
			"https://site.test:8443/robots.txt": makeResponse(200),
		});
		const checker = new RobotsChecker(fetchRobots);

		expect(await checker.check(PAGE)).toEqual({ isAllowed: false, reason: "rule" });
		expect(await checker.check(new URL("/public", SITE))).toEqual({ isAllowed: true });
		expect(await checker.getCrawlDelayMs(PAGE)).toBe(3000);
		expect(await checker.check(new URL("https://site.test:8443/private/page"))).toEqual({ isAllowed: true });
	});

	it("reads each origin's file once, also when asked at the same time", async () => {
		const fetchRobots = makeFetch({ [ROBOTS]: makeResponse(200, BLOCK_ALL) });
		const checker = new RobotsChecker(fetchRobots);
		await Promise.all([checker.check(PAGE), checker.getCrawlDelayMs(PAGE), checker.check(new URL("/b", SITE))]);
		await checker.check(PAGE);

		expect(fetchRobots).toHaveBeenCalledTimes(1);
	});

	it.each([400, 401, 403, 404, 410])("allows everything when the file answers %i", async (status) => {
		const checker = new RobotsChecker(makeFetch({ [ROBOTS]: makeResponse(status, BLOCK_ALL) }));

		expect(await checker.check(PAGE)).toEqual({ isAllowed: true });
	});

	it.each([429, 500, 503, 599, 600])("allows nothing when the file keeps answering %i", async (status) => {
		const fetchRobots = makeFetch({ [ROBOTS]: makeResponse(status) });
		const sleep = makeSleep();
		const checker = new RobotsChecker(fetchRobots, { sleep });

		expect(await checker.check(PAGE)).toEqual({
			isAllowed: false,
			reason: "unreachable",
			status,
			error: `robots.txt couldn't be read: HTTP ${status}`,
		});
		expect(await checker.getCrawlDelayMs(PAGE)).toBe(0);
		expect(fetchRobots).toHaveBeenCalledTimes(2);
		expect(sleep).toHaveBeenCalledTimes(1);
	});

	it("doesn't ask again when the site wants to be left alone for a long time, also behind a redirect", async () => {
		const refusal = { ...makeResponse(429), isFinal: true };
		const moved = { [ROBOTS]: makeResponse(301, "", "/1"), [`${SITE}/1`]: refusal };
		const cases: Array<Record<string, RobotsResponse>> = [{ [ROBOTS]: refusal }, moved];
		for (const answers of cases) {
			const fetchRobots = makeFetch(answers);
			const sleep = makeSleep();

			expect(await new RobotsChecker(fetchRobots, { sleep }).check(PAGE)).toMatchObject({ status: 429 });
			expect(fetchRobots).toHaveBeenCalledTimes(Object.keys(answers).length);
			expect(sleep).not.toHaveBeenCalled();
		}
	});

	it("allows nothing when the site gives no answer", async () => {
		const checker = new RobotsChecker(makeFetch({}), { sleep: makeSleep() });

		expect(await checker.check(PAGE)).toEqual({
			isAllowed: false,
			reason: "unreachable",
			status: null,
			error: "robots.txt couldn't be read: connection refused",
		});
	});

	it.each(["\n", "\r\n", "\r"])(
		"leaves the browser's list of what it did out of an error, since the rest can hold secret headers (line end %j)",
		async (lineEnd) => {
			const lines = ["connect ECONNREFUSED", "Call log:", "  - authorization: Bearer abc"];
			const fetchRobots = vi.fn(async (): Promise<RobotsResponse> => {
				throw new Error(lines.join(lineEnd));
			});

			expect(await new RobotsChecker(fetchRobots, { sleep: makeSleep() }).check(PAGE)).toMatchObject({
				error: "robots.txt couldn't be read: connect ECONNREFUSED",
			});
		},
	);

	it("blames the browser, not the site, for a failure of the browser's own, and then asks again", async () => {
		const fetchRobots = makeFetch({ [ROBOTS]: makeResponse(200, BLOCK_ALL) });
		fetchRobots.mockRejectedValueOnce(new BrowserError("The page crashed"));
		const checker = new RobotsChecker(fetchRobots, { sleep: makeSleep() });

		await expect(checker.check(PAGE)).rejects.toThrow("The page crashed");
		expect(await checker.check(PAGE)).toEqual({ isAllowed: false, reason: "rule" });
	});

	it("says why without secrets, also when the error has only a code", async () => {
		const getError = async (thrown: Error): Promise<unknown> =>
			new RobotsChecker(() => Promise.reject(thrown), { sleep: makeSleep() }).check(PAGE);

		expect(await getError(new Error("self-signed certificate; token=abc123"))).toMatchObject({
			error: "robots.txt couldn't be read: self-signed certificate; token=<SECRET>",
		});
		expect(await getError(Object.assign(new Error(""), { code: "ECONNREFUSED" }))).toMatchObject({
			error: "robots.txt couldn't be read: ECONNREFUSED",
		});
	});

	it("uses the second try when the first one fails", async () => {
		const fetchRobots = makeFetch({ [ROBOTS]: makeResponse(200, "User-agent: *\nAllow: /") });
		fetchRobots.mockResolvedValueOnce(makeResponse(503));

		expect(await new RobotsChecker(fetchRobots, { sleep: makeSleep() }).check(PAGE)).toEqual({ isAllowed: true });
	});

	it("follows five redirects, to other hosts too, and applies the rules to the first host", async () => {
		const fetchRobots = makeFetch({
			[ROBOTS]: makeResponse(301, "", "/1"),
			[`${SITE}/1`]: makeResponse(302, "", "https://other.test/2"),
			"https://other.test/2": makeResponse(303, "", "3"),
			"https://other.test/3": makeResponse(307, "", "//third.test/4"),
			"https://third.test/4": makeResponse(308, "", "/5"),
			"https://third.test/5": makeResponse(200, BLOCK_ALL),
		});

		expect(await new RobotsChecker(fetchRobots).check(PAGE)).toEqual({ isAllowed: false, reason: "rule" });
		expect(fetchRobots).toHaveBeenCalledTimes(6);
	});

	it("allows nothing when a redirect leads to a server error", async () => {
		const answers = { [ROBOTS]: makeResponse(301, "", "/1"), [`${SITE}/1`]: makeResponse(500) };
		const checker = new RobotsChecker(makeFetch(answers), { sleep: makeSleep() });

		expect(await checker.check(PAGE)).toMatchObject({ isAllowed: false, reason: "unreachable", status: 500 });
	});

	it("counts redirects without an end as no file", async () => {
		const fetchRobots = makeFetch({ [ROBOTS]: makeResponse(302, "", ROBOTS) });

		expect(await new RobotsChecker(fetchRobots).check(PAGE)).toEqual({ isAllowed: true });
		expect(fetchRobots).toHaveBeenCalledTimes(6);
	});

	it.each([null, "http://", "file:///robots.txt"])("counts a redirect to %j as no file", async (location) => {
		const fetchRobots = makeFetch({ [ROBOTS]: makeResponse(302, "", location) });

		expect(await new RobotsChecker(fetchRobots).check(PAGE)).toEqual({ isAllowed: true });
		expect(fetchRobots).toHaveBeenCalledTimes(1);
	});

	it("reads 500 KiB and drops the line cut in two there", async () => {
		const head = "User-agent: *\nDisallow: /early\n";
		const cutLine = "Disallow: /private-area\n";
		// The limit falls right after "Disallow: /", which on its own would block the whole site.
		const padding = `#${"x".repeat(LIMIT_BYTES - head.length - "Disallow: /".length - 2)}\n`;
		const text = `${head}${padding}${cutLine}Disallow: /late\n`;
		const checker = new RobotsChecker(makeFetch({ [ROBOTS]: makeResponse(200, text) }));
		const isAllowed = async (path: string): Promise<boolean> => (await checker.check(new URL(path, SITE))).isAllowed;

		expect(await isAllowed("/early")).toBe(false);
		expect(await isAllowed("/page")).toBe(true);
		expect(await isAllowed("/late")).toBe(true);
	});

	it("reads a file of just 500 KiB whole, with a byte order mark and no last line end", async () => {
		const start = "\uFEFFUser-agent: *\n#";
		const end = "\nDisallow: /private";
		const startBytes = new TextEncoder().encode(start).length;
		const text = `${start}${"x".repeat(LIMIT_BYTES - startBytes - end.length)}${end}`;
		const checker = new RobotsChecker(makeFetch({ [ROBOTS]: makeResponse(200, text) }));

		expect(await checker.check(PAGE)).toEqual({ isAllowed: false, reason: "rule" });
	});

	it("allows everything and reads nothing when robots.txt is ignored", async () => {
		const fetchRobots = makeFetch({ [ROBOTS]: makeResponse(200, `${BLOCK_ALL}\nCrawl-delay: 9`) });
		const checker = new RobotsChecker(fetchRobots, { isIgnored: true });

		expect(await checker.check(PAGE)).toEqual({ isAllowed: true });
		expect(await checker.getCrawlDelayMs(PAGE)).toBe(0);
		expect(fetchRobots).not.toHaveBeenCalled();
	});

	it("stops waiting for a request when the crawl is cancelled", async () => {
		const controller = new AbortController();
		const fetchRobots = vi.fn(() => new Promise<RobotsResponse>(() => {}));
		const checker = new RobotsChecker(fetchRobots, { signal: controller.signal });
		const waiting = Promise.allSettled([checker.check(PAGE), checker.getCrawlDelayMs(PAGE)]);
		const reason = new Error("stopped");
		controller.abort(reason);

		expect(await waiting).toEqual([
			{ status: "rejected", reason },
			{ status: "rejected", reason },
		]);
		await expect(checker.check(new URL("https://new.test/"))).rejects.toBe(reason);
		expect(fetchRobots).toHaveBeenCalledTimes(1);
	});

	it("decides nothing after a cancel, also from a file it has already read", async () => {
		const controller = new AbortController();
		const fetchRobots = makeFetch({ [ROBOTS]: makeResponse(200, BLOCK_ALL) });
		const checker = new RobotsChecker(fetchRobots, { signal: controller.signal });
		await checker.check(PAGE);
		const reason = new Error("stopped");
		controller.abort(reason);

		await expect(checker.check(PAGE)).rejects.toBe(reason);
		await expect(checker.getCrawlDelayMs(PAGE)).rejects.toBe(reason);
	});

	it("decides nothing after a cancel when robots.txt is ignored", async () => {
		const reason = new Error("stopped");
		const checker = new RobotsChecker(makeFetch({}), { isIgnored: true, signal: AbortSignal.abort(reason) });

		await expect(checker.check(PAGE)).rejects.toBe(reason);
		await expect(checker.getCrawlDelayMs(PAGE)).rejects.toBe(reason);
	});

	it("decides nothing when the crawl is cancelled just as the answer arrives", async () => {
		const controller = new AbortController();
		const reason = new Error("stopped");
		const fetchRobots = async (): Promise<RobotsResponse> => {
			queueMicrotask(() => queueMicrotask(() => controller.abort(reason)));
			return makeResponse(200);
		};

		await expect(new RobotsChecker(fetchRobots, { signal: controller.signal }).check(PAGE)).rejects.toBe(reason);
	});

	it("stops waiting for the second try when the crawl is cancelled", async () => {
		const controller = new AbortController();
		const fetchRobots = vi.fn(async (): Promise<RobotsResponse> => {
			// Cancel once the first answer has been handled, during the real one-second wait.
			setTimeout(() => controller.abort(new Error("stopped")), 5);
			return makeResponse(503);
		});

		await expect(new RobotsChecker(fetchRobots, { signal: controller.signal }).check(PAGE)).rejects.toThrow("stopped");
		expect(fetchRobots).toHaveBeenCalledTimes(1);
	});

	it("doesn't blame the site for a request that failed because of the cancel", async () => {
		const controller = new AbortController();
		const fetchRobots = async (): Promise<RobotsResponse> => {
			controller.abort(new Error("stopped"));
			throw new Error("browser closed");
		};

		await expect(new RobotsChecker(fetchRobots, { signal: controller.signal }).check(PAGE)).rejects.toThrow("stopped");
	});
});

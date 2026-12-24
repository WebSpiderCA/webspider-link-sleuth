import { describe, expect, it } from "vitest";

import { SiteDelay } from "./siteDelay";

const PAGE = new URL("https://site.test/page");

/** A clock that moves only when someone sleeps, so that no test really waits. */
class FakeTime {
	private now = 5000;
	/** Added to each sleep: negative for a timer that ends early. */
	private timerErrorMs: number;

	/**
	 * Create a clock.
	 * @param timerErrorMs How much longer each sleep takes than asked
	 */
	public constructor(timerErrorMs = 0) {
		this.timerErrorMs = timerErrorMs;
	}

	/** @return The time in milliseconds */
	public getNow = (): number => this.now;

	/**
	 * Move the clock instead of waiting.
	 * @param ms Milliseconds asked for
	 * @return A promise that resolves once the clock has moved
	 */
	public sleep = async (ms: number): Promise<void> => {
		// As with a real timer, everything that is ready runs before time passes.
		await new Promise((resolve) => setImmediate(resolve));
		this.now += Math.max(1, ms + this.timerErrorMs);
	};

	/**
	 * Let time pass without anyone sleeping.
	 * @param ms Milliseconds
	 */
	public pass(ms: number): void {
		this.now += ms;
	}
}

/**
 * Start requests one after another and measure the time between them.
 * @param siteDelay What to wait for
 * @param time The clock
 * @param urls The requests
 * @return A promise that resolves to each request's start, counted from the first one
 */
async function getStarts(siteDelay: SiteDelay, time: FakeTime, urls: URL[]): Promise<number[]> {
	const starts: number[] = [];
	await Promise.all(urls.map((url) => siteDelay.wait(url).then(() => starts.push(time.getNow()))));
	return starts.map((start) => start - starts[0]);
}

describe("SiteDelay", () => {
	it("starts the first request at once, and each next one after the delay", async () => {
		const time = new FakeTime();

		expect(await getStarts(new SiteDelay(100, time), time, [PAGE, PAGE, PAGE])).toEqual([0, 100, 200]);
		expect(time.getNow()).toBe(5200);
	});

	it("doesn't wait when the delay has already passed", async () => {
		const time = new FakeTime();
		const siteDelay = new SiteDelay(100, time);
		await siteDelay.wait(PAGE);
		time.pass(250);
		await siteDelay.wait(PAGE);

		expect(time.getNow()).toBe(5250);
	});

	it("shares the delay between a host's addresses, not between hosts", async () => {
		const time = new FakeTime();
		const siteDelay = new SiteDelay(100, time);
		await siteDelay.wait(PAGE);
		await siteDelay.wait(new URL("https://other.test/"));
		expect(time.getNow()).toBe(5000);

		await siteDelay.wait(new URL("http://site.test:8080/file.css"));
		expect(time.getNow()).toBe(5100);
	});

	it("sleeps again when a timer ends early", async () => {
		const time = new FakeTime(-3);

		expect(await getStarts(new SiteDelay(100, time), time, [PAGE, PAGE])).toEqual([0, 100]);
	});

	it("holds every later request on the site to its crawl delay, when that is longer", async () => {
		const time = new FakeTime();
		const siteDelay = new SiteDelay(100, time);
		await siteDelay.wait(PAGE);
		siteDelay.setCrawlDelay(PAGE, 2000);
		siteDelay.setCrawlDelay(PAGE, 50);
		await siteDelay.wait(new URL("https://site.test/image.png"));
		expect(time.getNow()).toBe(7000);

		siteDelay.setCrawlDelay(new URL("https://other.test/"), 50);
		expect(await getStarts(siteDelay, time, Array<URL>(2).fill(new URL("https://other.test/")))).toEqual([0, 100]);
	});

	it("applies a crawl delay to a request already waiting, and after one that had no delay", async () => {
		const time = new FakeTime();
		const siteDelay = new SiteDelay(0, {
			getNow: time.getNow,
			sleep: async (ms) => {
				siteDelay.setCrawlDelay(PAGE, 3000);
				await time.sleep(ms);
			},
		});
		await siteDelay.wait(PAGE);
		siteDelay.setCrawlDelay(PAGE, 1000);
		await siteDelay.wait(PAGE);

		expect(time.getNow()).toBe(8000);
	});

	it("counts from when the browser sent a request, also for one that waits already", async () => {
		const time = new FakeTime();
		const siteDelay = new SiteDelay(700, time);
		await siteDelay.wait(PAGE);
		const waiting = siteDelay.wait(PAGE);
		time.pass(125);
		siteDelay.noteStart(PAGE);
		await waiting;

		expect(time.getNow()).toBe(5000 + 125 + 700);
	});

	it("rejects everyone waiting when the crawl is cancelled", async () => {
		const controller = new AbortController();
		const siteDelay = new SiteDelay(3_600_000, { signal: controller.signal });
		await siteDelay.wait(PAGE);
		const waiting = Promise.allSettled([siteDelay.wait(PAGE), siteDelay.wait(PAGE), siteDelay.wait(PAGE)]);
		// Let the first one start its sleep.
		await new Promise((resolve) => setImmediate(resolve));
		const reason = new Error("stopped");
		controller.abort(reason);

		expect(await waiting).toEqual(Array(3).fill({ status: "rejected", reason }));
		await expect(siteDelay.wait(new URL("https://new.test/"))).rejects.toBe(reason);
	});

	it("rejects a request when the crawl is cancelled just as its wait ends", async () => {
		const time = new FakeTime();
		const controller = new AbortController();
		const reason = new Error("stopped");
		const siteDelay = new SiteDelay(100, {
			signal: controller.signal,
			getNow: time.getNow,
			sleep: async (ms) => {
				await time.sleep(ms);
				queueMicrotask(() => controller.abort(reason));
			},
		});
		await siteDelay.wait(PAGE);

		await expect(siteDelay.wait(PAGE)).rejects.toBe(reason);
	});

	it("rejects a request that needs no wait when the crawl is cancelled before it starts", async () => {
		const controller = new AbortController();
		const siteDelay = new SiteDelay(0, { signal: controller.signal });
		const reason = new Error("stopped");
		const waiting = siteDelay.wait(PAGE);
		queueMicrotask(() => controller.abort(reason));

		await expect(waiting).rejects.toBe(reason);
	});

	it("lets the next request go on after one that failed to wait", async () => {
		const time = new FakeTime();
		let hasFailed = false;
		const siteDelay = new SiteDelay(100, {
			getNow: time.getNow,
			sleep: async (ms) => {
				if (hasFailed) return time.sleep(ms);
				hasFailed = true;
				throw new Error("no timer");
			},
		});
		const waiting = [siteDelay.wait(PAGE), siteDelay.wait(PAGE), siteDelay.wait(PAGE)];

		expect((await Promise.allSettled(waiting)).map((result) => result.status)).toEqual([
			"fulfilled",
			"rejected",
			"fulfilled",
		]);
	});

	it("really waits with its own clock and sleep", async () => {
		const siteDelay = new SiteDelay(30);
		await siteDelay.wait(PAGE);
		const start = performance.now();
		await siteDelay.wait(PAGE);

		// The first request started a moment before `start`.
		expect(performance.now() - start).toBeGreaterThan(20);
	});

	it("holds back a site's requests during a pause, the first one too, and no other site's", async () => {
		const time = new FakeTime();
		const siteDelay = new SiteDelay(100, { getNow: time.getNow, sleep: time.sleep });
		const startedAt = time.getNow();
		siteDelay.pause(PAGE, 5000);
		siteDelay.pause(PAGE, 2000);
		await siteDelay.wait(new URL("https://other.test/"));

		expect(time.getNow() - startedAt).toBe(0);
		await siteDelay.wait(PAGE);
		expect(time.getNow() - startedAt).toBe(5000);
		expect(await getStarts(siteDelay, time, [PAGE, PAGE])).toEqual([0, 100]);
	});

	it("notices a pause that begins while a request waits for its turn", async () => {
		const time = new FakeTime();
		const siteDelay = new SiteDelay(100, { getNow: time.getNow, sleep: time.sleep });
		await siteDelay.wait(PAGE);
		const startedAt = time.getNow();
		const waiting = siteDelay.wait(PAGE);
		siteDelay.pause(PAGE, 3000);
		await waiting;

		expect(time.getNow() - startedAt).toBe(3000);
	});
});

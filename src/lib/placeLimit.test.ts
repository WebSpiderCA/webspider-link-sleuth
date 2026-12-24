import { describe, expect, it } from "vitest";

import { sleep } from "./cancel";
import { PlaceLimit } from "./placeLimit";

// More about it is tested in pagePool.test.ts: a page's place is one of these.

describe("PlaceLimit", () => {
	it.each([
		[2, 2],
		[1.9, 1],
		[0, 1],
		[NaN, 1],
	])("runs at most that many tasks at once: %d", async (limit, expected) => {
		const places = new PlaceLimit(limit);
		let running = 0;
		let most = 0;
		const task = async (): Promise<void> => {
			most = Math.max(most, ++running);
			await sleep(2);
			running--;
		};
		await Promise.all([1, 2, 3, 4, 5].map(() => places.run(task)));

		expect(most).toBe(expected);
	});

	it("gives the task's result, and frees the place of one that fails", async () => {
		const places = new PlaceLimit(1);
		const failing = places.run(() => Promise.reject(new Error("no")));
		const next = places.run(async () => "yes");

		await expect(failing).rejects.toThrow("no");
		expect(await next).toBe("yes");
	});

	it("ends the wait for a place when the crawl is cancelled, but not a running task", async () => {
		const controller = new AbortController();
		const places = new PlaceLimit(1, controller.signal);
		const running = places.run(async () => {
			await sleep(20);
			return "done";
		});
		const waiting = places.run(async () => "never");
		controller.abort(new Error("stopped"));

		await expect(waiting).rejects.toThrow("stopped");
		await expect(places.run(async () => "never")).rejects.toThrow("stopped");
		expect(await running).toBe("done");
	});
});

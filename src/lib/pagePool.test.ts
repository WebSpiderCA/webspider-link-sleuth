import type { Page } from "playwright-core";

import { describe, expect, it, vi } from "vitest";

import { sleep } from "./cancel";
import { PagePool } from "./pagePool";

/** A stand-in page: it only knows whether it is open, and which events it was asked for. */
type FakePage = { close: ReturnType<typeof vi.fn>; on: ReturnType<typeof vi.fn> };

/** A stand-in browser that takes a moment to open a page, and counts how many are open. */
class FakeContext {
	public openCount = 0;
	public maxOpenCount = 0;
	public pages: FakePage[] = [];

	/** Open a page. */
	public async newPage(): Promise<Page> {
		await sleep(1);
		this.openCount++;
		this.maxOpenCount = Math.max(this.maxOpenCount, this.openCount);
		const page: FakePage = {
			close: vi.fn(async () => {
				this.openCount--;
			}),
			on: vi.fn(),
		};
		this.pages.push(page);
		return page as unknown as Page;
	}
}

/** Get a task that waits until it is told to end. */
function makeOpenTask(): { task: () => Promise<void>; end: () => void } {
	let end = (): void => {};
	const ended = new Promise<void>((resolve) => {
		end = resolve;
	});
	return { task: () => ended, end };
}

describe("PagePool", () => {
	it("never has more pages open than its limit, however many tasks start together", async () => {
		const context = new FakeContext();
		const pool = new PagePool(context, 1);
		await Promise.all([1, 2, 3].map(() => pool.run(async () => sleep(1))));

		expect(context.maxOpenCount).toBe(1);
		expect(context.pages).toHaveLength(3);
	});

	it("uses its whole limit", async () => {
		const context = new FakeContext();
		const pool = new PagePool(context, 3);
		await Promise.all([1, 2, 3, 4, 5].map(() => pool.run(async () => sleep(5))));

		expect(context.maxOpenCount).toBe(3);
		expect(context.openCount).toBe(0);
	});

	it.each([
		[2.9, 2],
		[0, 1],
		[-1, 1],
		[NaN, 1],
	])("takes a limit of %d as %d", async (limit, expected) => {
		const context = new FakeContext();
		const pool = new PagePool(context, limit);
		await Promise.all([1, 2, 3, 4].map(() => pool.run(async () => sleep(5))));

		expect(context.maxOpenCount).toBe(expected);
	});

	it("gives the task's result, and its page is closed by then", async () => {
		const context = new FakeContext();

		await expect(new PagePool(context, 1).run(async () => "done")).resolves.toBe("done");
		expect(context.openCount).toBe(0);
	});

	it("closes the page of a task that fails, and goes on with the next", async () => {
		const context = new FakeContext();
		const pool = new PagePool(context, 1);
		const failing = pool.run(async () => {
			throw new Error("broken");
		});
		const next = pool.run(async () => "next");

		await expect(failing).rejects.toThrow("broken");
		await expect(next).resolves.toBe("next");
		expect(context.openCount).toBe(0);
	});

	it("goes on when a page doesn't open", async () => {
		const context = new FakeContext();
		const newPage = vi.spyOn(context, "newPage").mockRejectedValueOnce(new Error("no page"));
		const pool = new PagePool(context, 1);
		const failing = pool.run(async () => "never");
		const next = pool.run(async () => "next");

		await expect(failing).rejects.toThrow("no page");
		await expect(next).resolves.toBe("next");
		expect(newPage).toHaveBeenCalledTimes(2);
	});

	it("keeps a task's result when its page can't be closed", async () => {
		const context = new FakeContext();
		const pool = new PagePool(context, 1);
		const result = pool.run(async (page) => {
			vi.mocked(page.close).mockRejectedValue(new Error("the browser is gone"));
			return "done";
		});

		await expect(result).resolves.toBe("done");
	});

	it("does what comes before closing first, and closes the page also when that fails", async () => {
		const context = new FakeContext();
		const steps: string[] = [];
		const pool = new PagePool(context, 1, undefined, async (page) => {
			vi.mocked(page.close).mockImplementation(async () => void steps.push("close"));
			steps.push("before");
			throw new Error("the page crashed");
		});

		await expect(pool.run(async () => "done")).resolves.toBe("done");
		expect(steps).toEqual(["before", "close"]);
	});

	it("ends every waiting task when the crawl is cancelled", async () => {
		const context = new FakeContext();
		const controller = new AbortController();
		const pool = new PagePool(context, 1, controller.signal);
		const { task, end } = makeOpenTask();
		const running = pool.run(task);
		const waiting = [pool.run(task), pool.run(task)];
		await sleep(10);
		controller.abort(new Error("stopped"));

		for (const run of waiting) await expect(run).rejects.toThrow("stopped");
		await expect(pool.run(task)).rejects.toThrow("stopped");
		end();
		await running;
		expect(context.pages).toHaveLength(1);
		expect(context.openCount).toBe(0);
	});

	it("closes a page that opens only after the cancel", async () => {
		const context = new FakeContext();
		const controller = new AbortController();
		const task = vi.fn();
		const running = new PagePool(context, 1, controller.signal).run(task);
		await Promise.resolve();
		controller.abort(new Error("stopped"));

		await expect(running).rejects.toThrow("stopped");
		await sleep(20);
		expect(context.pages[0].close).toHaveBeenCalledOnce();
		expect(task).not.toHaveBeenCalled();
	});
});

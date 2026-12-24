import { describe, expect, it, vi } from "vitest";

import { WorkQueue } from "./workQueue";

/** Work that ends when the test says so. */
type OpenTask = { run: () => Promise<void>; finish: () => void; fail: (error: Error) => void };

/**
 * Create work that ends when the test says so.
 * @param log Gets the name when the work starts
 * @param name The name
 * @return The work, and how to end it
 */
function makeTask(log: string[], name: string): OpenTask {
	let finish = (): void => {};
	let fail = (_error: Error): void => {};
	const ended = new Promise<void>((resolve, reject) => {
		finish = resolve;
		fail = reject;
	});
	const run = (): Promise<void> => {
		log.push(name);
		return ended;
	};
	return { run, finish, fail };
}

/** Let everything that can happen now happen. */
async function settle(): Promise<void> {
	await new Promise((resolve) => setImmediate(resolve));
}

/**
 * Fail the test when a task fails that shouldn't.
 * @param error What it failed with
 */
function rejectFailure(error: unknown): void {
	throw error;
}

describe("WorkQueue", () => {
	it("runs tasks in order, never more at once than the limit", async () => {
		const queue = new WorkQueue(2);
		const log: string[] = [];
		const tasks = ["a", "b", "c", "d"].map((name) => makeTask(log, name));
		for (const task of tasks) queue.add(task.run, rejectFailure);
		await settle();
		expect(log).toEqual(["a", "b"]);

		tasks[1].finish();
		await settle();
		expect(log).toEqual(["a", "b", "c"]);

		for (const task of tasks) task.finish();
		await queue.waitUntilIdle();
		expect(log).toEqual(["a", "b", "c", "d"]);
	});

	it.each([0, -1, Number.NaN, 0.5, 1.5])("runs one task at a time with a limit of %d", async (limit) => {
		const queue = new WorkQueue(limit);
		const log: string[] = [];
		const tasks = ["a", "b"].map((name) => makeTask(log, name));
		for (const task of tasks) queue.add(task.run, rejectFailure);
		await settle();
		expect(log).toEqual(["a"]);

		for (const task of tasks) task.finish();
		await queue.waitUntilIdle();
	});

	it("starts everything at once with an endless limit", async () => {
		const queue = new WorkQueue(Number.POSITIVE_INFINITY);
		const log: string[] = [];
		const tasks = ["a", "b", "c"].map((name) => makeTask(log, name));
		for (const task of tasks) queue.add(task.run, rejectFailure);
		await settle();
		expect(log).toEqual(["a", "b", "c"]);

		for (const task of tasks) task.finish();
		await queue.waitUntilIdle();
	});

	it("doesn't start a task before add returns", async () => {
		const queue = new WorkQueue(1);
		const log: string[] = [];
		queue.add(async () => void log.push("task"), rejectFailure);
		log.push("added");
		await queue.waitUntilIdle();

		expect(log).toEqual(["added", "task"]);
	});

	it("is idle when empty, and only after the tasks that tasks and handlers add", async () => {
		const queue = new WorkQueue(1);
		await queue.waitUntilIdle();
		const log: string[] = [];
		const addLast = (): void => queue.add(async () => void log.push("last"), rejectFailure);
		queue.add(async () => {
			queue.add(() => Promise.reject(new Error("failed")), addLast);
		}, rejectFailure);
		await Promise.all([queue.waitUntilIdle(), queue.waitUntilIdle()]);

		expect(log).toEqual(["last"]);
	});

	it("isn't idle while a task runs that was added just after the last one ended", async () => {
		const queue = new WorkQueue(1);
		const log: string[] = [];
		const late = makeTask(log, "late");
		const last = makeTask(log, "last");
		const addLast = (): void => queueMicrotask(() => queue.add(last.run, rejectFailure));
		const addLate = (): void => queueMicrotask(() => queue.add(late.run, addLast));
		queue.add(() => Promise.reject(new Error("failed")), addLate);
		let isIdle = false;
		const idle = queue.waitUntilIdle().then(() => {
			isIdle = true;
		});
		await settle();
		expect(log).toEqual(["late"]);
		expect(isIdle).toBe(false);

		// And the same once more, for a second task added that way.
		late.fail(new Error("failed too"));
		await settle();
		expect(log).toEqual(["late", "last"]);
		expect(isIdle).toBe(false);

		last.finish();
		await idle;
	});

	it("gives each failure to its own handler, before it is idle, and goes on", async () => {
		const queue = new WorkQueue(1);
		const errors: unknown[] = [];
		const run = vi.fn(async () => {});
		queue.add(
			() => Promise.reject(new Error("first")),
			(error) => errors.push(error),
		);
		queue.add(
			() => {
				throw new Error("second");
			},
			(error) => errors.push(error),
		);
		queue.add(run, rejectFailure);
		await queue.waitUntilIdle();

		expect(errors).toEqual([new Error("first"), new Error("second")]);
		expect(run).toHaveBeenCalledTimes(1);
	});

	it("reports an error in a handler once the rest is done", async () => {
		const queue = new WorkQueue(1);
		const run = vi.fn(async () => {});
		queue.add(
			() => Promise.reject(new Error("failed")),
			() => {
				throw new Error("handler failed");
			},
		);
		queue.add(run, rejectFailure);

		await expect(queue.waitUntilIdle()).rejects.toThrow("handler failed");
		expect(run).toHaveBeenCalledTimes(1);
	});

	it("fails the tasks that haven't started when cancelled, and waits for those that have", async () => {
		const controller = new AbortController();
		const queue = new WorkQueue(1, controller.signal);
		const log: string[] = [];
		const running = makeTask(log, "running");
		const errors: unknown[] = [];
		queue.add(running.run, rejectFailure);
		// Enough of them that handling one inside another would overflow the stack.
		const waitingCount = 20_000;
		for (let i = 0; i < waitingCount; i++) queue.add(makeTask(log, "waiting").run, (error) => errors.push(error));
		await settle();
		const reason = new Error("stopped");
		controller.abort(reason);
		let isIdle = false;
		const idle = queue.waitUntilIdle().then(() => {
			isIdle = true;
		});
		await settle();
		expect(isIdle).toBe(false);

		running.finish();
		await idle;
		queue.add(makeTask(log, "late").run, (error) => errors.push(error));
		await queue.waitUntilIdle();

		expect(log).toEqual(["running"]);
		expect(errors).toHaveLength(waitingCount + 1);
		expect(errors.every((error) => error === reason)).toBe(true);
	});
});

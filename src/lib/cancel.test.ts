import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sleep, waitOrCancel, waitWithTimeout } from "./cancel";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

describe("sleep", () => {
	it("resolves when the time is up", async () => {
		await expect(sleep(1, new AbortController().signal)).resolves.toBeUndefined();
	});

	it("ends at once with the reason when cancelled", async () => {
		const controller = new AbortController();
		const sleeping = sleep(HOUR_MS, controller.signal);
		controller.abort(new Error("stopped"));

		await expect(sleeping).rejects.toThrow("stopped");
	});

	it("doesn't start when already cancelled", async () => {
		await expect(sleep(HOUR_MS, AbortSignal.abort(new Error("stopped")))).rejects.toThrow("stopped");
	});

	it("doesn't turn a wait too long for a timer into no wait", async () => {
		const controller = new AbortController();
		let hasEnded = false;
		const sleeping = sleep(35 * DAY_MS, controller.signal).then(() => {
			hasEnded = true;
		});
		await sleep(30);
		controller.abort(new Error("stopped"));

		await expect(sleeping).rejects.toThrow("stopped");
		expect(hasEnded).toBe(false);
	});
});

describe("waitOrCancel", () => {
	const unhandled = vi.fn();

	beforeEach(() => {
		unhandled.mockClear();
		process.on("unhandledRejection", unhandled);
	});

	afterEach(() => {
		process.off("unhandledRejection", unhandled);
	});

	it("gives the work's result or error", async () => {
		const { signal } = new AbortController();

		await expect(waitOrCancel(Promise.resolve("done"), signal)).resolves.toBe("done");
		await expect(waitOrCancel(Promise.reject(new Error("failed")), signal)).rejects.toThrow("failed");
		await expect(waitOrCancel(Promise.resolve("done"))).resolves.toBe("done");
	});

	it("stops waiting for work that never ends", async () => {
		const controller = new AbortController();
		const waiting = waitOrCancel(new Promise<void>(() => {}), controller.signal);
		controller.abort(new Error("stopped"));

		await expect(waiting).rejects.toThrow("stopped");
		await expect(waitOrCancel(new Promise<void>(() => {}), controller.signal)).rejects.toThrow("stopped");
	});

	it("drops an error that comes after the cancel", async () => {
		const controller = new AbortController();
		let failWork = (_error: Error): void => {};
		const work = new Promise<void>((_resolve, reject) => {
			failWork = reject;
		});
		const waiting = waitOrCancel(work, controller.signal);
		controller.abort(new Error("stopped"));
		await expect(waiting).rejects.toThrow("stopped");
		failWork(new Error("too late"));
		await sleep(1);

		expect(unhandled).not.toHaveBeenCalled();
	});
});

describe("waitWithTimeout", () => {
	it("gives the work's result or its error", async () => {
		await expect(waitWithTimeout(Promise.resolve("done"), HOUR_MS, "too slow")).resolves.toBe("done");
		await expect(waitWithTimeout(Promise.reject(new Error("failed")), HOUR_MS, "too slow")).rejects.toThrow("failed");
	});

	it("gives up when the time is up", async () => {
		await expect(waitWithTimeout(new Promise(() => {}), 1, "too slow")).rejects.toThrow("too slow");
	});

	it("ends at once with the reason when cancelled", async () => {
		const controller = new AbortController();
		const waiting = waitWithTimeout(new Promise(() => {}), HOUR_MS, "too slow", controller.signal);
		controller.abort(new Error("stopped"));

		await expect(waiting).rejects.toThrow("stopped");
	});

	it("leaves no timer behind that would keep the program running", async () => {
		const clearing = vi.spyOn(AbortController.prototype, "abort");
		await waitWithTimeout(Promise.resolve(), HOUR_MS, "too slow");

		expect(clearing).toHaveBeenCalledOnce();
		clearing.mockRestore();
	});
});

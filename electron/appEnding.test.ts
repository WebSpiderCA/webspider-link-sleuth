import { beforeEach, describe, expect, it, vi } from "vitest";

import { AppEnding } from "./appEnding";

const logger = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };

let jobCount: number;
let answer: (isWanted: boolean) => void;
let finishStop: (err?: Error) => void;
/** What was done, in order. */
let steps: string[];
let ending: AppEnding;

beforeEach(() => {
	vi.clearAllMocks();
	jobCount = 0;
	steps = [];
	ending = new AppEnding({
		countActiveJobs: () => jobCount,
		askUser: (count) => {
			steps.push(`ask ${count}`);
			return new Promise((resolve) => (answer = resolve));
		},
		stop: () => {
			steps.push("stop");
			return new Promise((resolve, reject) => (finishStop = (err) => (err ? reject(err) : resolve())));
		},
		tellUser: (message) => {
			steps.push(`tell ${message}`);
			return Promise.resolve();
		},
		quit: () => steps.push("quit"),
		logger,
	});
});

/** Ask whether the window may close. True when it may. */
function mayClose(): boolean {
	const preventDefault = vi.fn();
	ending.handleRequest({ preventDefault });
	return !preventDefault.mock.calls.length;
}

describe("AppEnding", () => {
	it("holds the app until everything has stopped, without a question when no job runs", async () => {
		expect(mayClose()).toBe(false);
		expect(steps).toEqual(["stop"]);
		expect(ending.isEnding()).toBe(true);
		// Again, while it stops.
		expect(mayClose()).toBe(false);
		expect(steps).toEqual(["stop"]);

		finishStop();
		await vi.waitFor(() => expect(steps).toEqual(["stop", "quit"]));
		expect(mayClose()).toBe(true);
	});

	it("asks once while jobs run, and goes on when the user wants to keep them", async () => {
		jobCount = 2;
		expect([mayClose(), mayClose()]).toEqual([false, false]);
		expect(steps).toEqual(["ask 2"]);
		expect(ending.isEnding()).toBe(false);

		answer(false);
		await vi.waitFor(() => {
			mayClose();
			expect(steps).toEqual(["ask 2", "ask 2"]);
		});
		answer(true);
		await vi.waitFor(() => expect(steps).toEqual(["ask 2", "ask 2", "stop"]));
		finishStop();
		await vi.waitFor(() => expect(steps.at(-1)).toBe("quit"));
	});

	it("ends without asking when it is told to, also in the middle of the question", async () => {
		jobCount = 1;
		mayClose();
		const isDone = ending.end();
		answer(false);
		finishStop();
		await isDone;
		await ending.end();
		expect(steps).toEqual(["ask 1", "stop", "quit"]);
		expect(mayClose()).toBe(true);
	});

	it("ends all the same when a job doesn't stop, and tells the user, if there is one", async () => {
		mayClose();
		finishStop(new Error("Some jobs didn't stop in time."));
		await vi.waitFor(() => expect(steps).toEqual(["stop", "tell Some jobs didn't stop in time.", "quit"]));
		expect(logger.error).toHaveBeenCalledWith("ERROR: Some jobs didn't stop in time.");
	});

	it("shows nothing when nobody may be there to read it", async () => {
		const isDone = ending.end();
		finishStop(new Error("Too late."));
		await isDone;
		expect(steps).toEqual(["stop", "quit"]);
		expect(logger.error).toHaveBeenCalledOnce();
	});

	it("keeps the jobs when the question can't be shown", async () => {
		const stop = vi.fn();
		const askUser = (): Promise<boolean> => Promise.reject(new Error("No screen."));
		const parts = { countActiveJobs: () => 1, askUser, stop, tellUser: vi.fn(), quit: vi.fn(), logger };
		const other = new AppEnding(parts);
		other.handleRequest({ preventDefault: vi.fn() });
		await vi.waitFor(() => expect(logger.error).toHaveBeenCalledWith("ERROR: No screen."));
		expect(stop).not.toHaveBeenCalled();
	});
});

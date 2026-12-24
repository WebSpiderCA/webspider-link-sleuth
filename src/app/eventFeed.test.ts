import type { AppEvent } from "../types/app";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "./apiClient";
import { EventFeed } from "./eventFeed";

type Step = Error | string[] | "silent";
let told: string[];
let events: AppEvent[];
let asked: number[];

beforeEach(() => {
	vi.useFakeTimers();
	told = [];
	events = [];
	asked = [];
});

afterEach(() => {
	vi.useRealTimers();
});

/** Make a feed whose connections go as the steps say, one after the other. */
function makeFeed(steps: Step[], load: () => Promise<number> = () => Promise.resolve(5)): EventFeed {
	const openStream = (after: number, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> => {
		asked.push(after);
		const step = steps.shift() ?? ['{"type":"end"}\n'];
		if (step instanceof Error) return Promise.reject(step);
		return Promise.resolve(
			new ReadableStream<Uint8Array>({
				start(controller) {
					if (step === "silent") {
						signal.addEventListener("abort", () => controller.error(new Error("Aborted")));
						return;
					}
					for (const piece of step) controller.enqueue(new TextEncoder().encode(piece));
					controller.close();
				},
			}),
		);
	};
	return new EventFeed(
		{ connect: () => Promise.resolve(), openStream },
		{ load, onEvent: (event) => events.push(event), onConnection: (state, text) => told.push(state + text) },
	);
}

describe("EventFeed", () => {
	it("reads events that come in pieces, and stops when the app closes", async () => {
		await makeFeed([['{"seq":6,"type":"removed",', '"jobId":"é"}\n{"type":"ping"}\n{"type":"end"}\n']]).run();
		expect(events).toEqual([{ seq: 6, type: "removed", jobId: "é" }, { type: "ping" }]);
		expect(told).toEqual(["connected", "closed"]);
	});

	it("connects again after the last event when the connection breaks, without loading anew", async () => {
		const load = vi.fn(() => Promise.resolve(5));
		const lost = new ApiError("no-answer", "");
		const running = makeFeed([['{"seq":9,"type":"removed","jobId":"a"}\n'], lost, lost], load).run();
		await vi.runAllTimersAsync();
		await running;
		expect(asked).toEqual([5, 9, 9, 9]);
		expect(load).toHaveBeenCalledTimes(1);
		expect(told).toEqual(["connected", "lost", "lost", "lost", "connected", "closed"]);
	});

	it("takes a connection without a sign of life for dead", async () => {
		const running = makeFeed(["silent"]).run();
		await vi.advanceTimersByTimeAsync(44_000);
		expect(told).toEqual(["connected"]);
		await vi.runAllTimersAsync();
		await running;
		expect(told).toEqual(["connected", "lost", "connected", "closed"]);
	});

	it("ends when the app doesn't know the page, or is closing", async () => {
		await makeFeed([new ApiError("no-session", "No.")]).run();
		await makeFeed([], () => Promise.reject(new ApiError("bad-code", "No."))).run();
		await makeFeed([new ApiError("closing", "Bye.")]).run();
		expect(told).toEqual(["no-session", "no-session", "closed"]);
	});

	it("says why the server refuses the stream, and tries at once when asked to", async () => {
		const feed = makeFeed([new ApiError("too-many-streams", "Close a tab.")]);
		const running = feed.run();
		await vi.advanceTimersByTimeAsync(0);
		expect(told).toEqual(["lostClose a tab."]);
		feed.retryNow();
		await running;
		expect(told.at(-1)).toBe("closed");
	});
});

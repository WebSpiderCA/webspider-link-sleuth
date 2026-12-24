import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EventEmitter } from "node:events";

import { CancelledError, CancelSignals } from "./cancelSignals";

const onCancel = vi.fn();
const onStopNow = vi.fn();
let source: EventEmitter;
let signals: CancelSignals;

beforeEach(() => {
	vi.useFakeTimers();
	vi.clearAllMocks();
	source = new EventEmitter();
	signals = new CancelSignals({ onCancel, onStopNow }, source as unknown as NodeJS.Process);
	signals.listen();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("CancelSignals", () => {
	it("cancels the run at the first signal, whichever it is", () => {
		for (const name of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) expect(source.listenerCount(name)).toBe(1);
		source.emit("SIGTERM");

		expect(signals.getSignal().reason).toBeInstanceOf(CancelledError);
		expect(onCancel).toHaveBeenCalledOnce();
		expect(onStopNow).not.toHaveBeenCalled();
	});

	it("ends the program at the second one", () => {
		source.emit("SIGINT");
		vi.advanceTimersByTime(1000);
		source.emit("SIGINT");

		expect(onCancel).toHaveBeenCalledOnce();
		expect(onStopNow).toHaveBeenCalledOnce();
	});

	it("takes one Ctrl+C that npm passes on as well for one", () => {
		source.emit("SIGINT");
		vi.advanceTimersByTime(20);
		source.emit("SIGINT");

		expect(onStopNow).not.toHaveBeenCalled();
	});

	it("does nothing once the result is there, and doesn't give the signals back to the system", () => {
		signals.finish();
		source.emit("SIGINT");

		expect(source.listenerCount("SIGINT")).toBe(1);
		expect(onCancel).not.toHaveBeenCalled();
	});
});

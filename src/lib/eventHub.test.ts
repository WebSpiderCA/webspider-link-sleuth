import type { AppEvent, JobLogLine } from "../types/app";
import type { ServerResponse } from "node:http";

import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EventHub } from "./eventHub";

// Whole streams, over a connection, are tested in appServer.test.ts.

const LINE: JobLogLine = { at: "2026-01-02T03:04:05.000Z", level: "info", text: "" };

/** An answer that keeps what is written to it. */
class FakeResponse extends EventEmitter {
	public req: { headers: Record<string, string>; readableEnded: boolean } = { headers: {}, readableEnded: false };
	public writableLength = 0;
	public isEnded = false;
	public isDestroyed = false;
	private text = "";

	public writeHead(): void {
		/* The headers are looked at over a connection. */
	}
	public flushHeaders(): void {
		/* Nothing to send. */
	}
	public write(text: string): void {
		this.text += text;
	}
	public end(text: string): void {
		this.text += text;
		this.isEnded = true;
	}
	public destroy(): void {
		this.isDestroyed = true;
	}
	/** Get the events that were written. */
	public getEvents(): AppEvent[] {
		return this.text
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line) as AppEvent);
	}
	/** Get their numbers, or their types when they have none. */
	public getNumbers(): (number | string)[] {
		return this.getEvents().map((event) => ("seq" in event && event.type !== "reset" ? event.seq : event.type));
	}
}

let hub: EventHub;

beforeEach(() => {
	vi.useFakeTimers();
	hub = new EventHub();
});

afterEach(() => {
	hub.close();
	vi.useRealTimers();
});

/** Publish so many events. */
function publish(count: number, text = ""): void {
	for (let i = 0; i < count; i++) hub.publish({ type: "log", jobId: "1", line: { ...LINE, text } });
}

/** Open a stream. */
function open(after: number): FakeResponse {
	const response = new FakeResponse();
	hub.openStream(response as unknown as ServerResponse, after);
	return response;
}

describe("EventHub", () => {
	it("sends the events after a number, and then those that come", () => {
		publish(3);
		const response = open(1);
		publish(1);

		expect(response.getNumbers()).toEqual([2, 3, 4]);
		expect(hub.getSeq()).toBe(4);
		expect(open(4).getNumbers()).toEqual([]);
	});

	it("says so when the events in between are gone, and goes on from there", () => {
		publish(2002);
		const response = open(1);
		publish(1);

		expect(response.getEvents()[0]).toEqual({ type: "reset", seq: 2002 });
		expect(response.getNumbers()).toEqual(["reset", 2003]);
		expect(open(2).getNumbers()).toEqual(["reset"]);
		expect(open(3).getNumbers()).toHaveLength(2000);
	});

	it("says so for a number of another session", () => {
		expect(open(7).getEvents()).toEqual([{ type: "reset", seq: 0 }]);
	});

	it("keeps less of long events, so that the memory has a limit", () => {
		publish(100, "x".repeat(100_000));
		expect(open(0).getNumbers()).toEqual(["reset"]);
		expect(open(70).getNumbers()).toHaveLength(30);
	});

	it("sends a sign of life now and then", () => {
		const response = open(0);
		vi.advanceTimersByTime(31_000);
		expect(response.getNumbers()).toEqual(["ping", "ping"]);
	});

	it("refuses a stream too many, until one is closed", () => {
		const responses = Array.from({ length: 8 }, () => open(0));
		expect(() => open(0)).toThrow("too many tabs");
		responses[3].emit("close");
		expect(() => open(0)).not.toThrow();
	});

	it("ends the stream of a reader that has stopped reading", () => {
		const response = open(0);
		response.writableLength = 20_000_000;
		publish(2);
		expect(response.isDestroyed).toBe(true);
		expect(response.getNumbers()).toEqual([1]);
	});

	it("says goodbye when the app closes", () => {
		const response = open(0);
		hub.close();
		expect(response.getEvents()).toEqual([{ type: "end" }]);
		expect(response.isEnded).toBe(true);
	});
});

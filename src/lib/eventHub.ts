import type { AppEvent, AppEventData } from "../types/app";
import type { ServerResponse } from "node:http";

import { AppError, COMMON_HEADERS, endUnreadConnection } from "./httpReplies";

/** The most streams at once: a page needs one, and a few pages can be open. */
const MAX_STREAMS = 8;
/** The events kept for a page that connects again: about four minutes of two busy jobs. */
const MAX_EVENTS = 2000;
/** The most characters of them. A job's view can be long when it has many patterns. */
const MAX_KEPT_LENGTH = 4_000_000;
/** The most bytes that wait for a slow reader: more than all kept events. Then its stream ends, and it connects again. */
const MAX_WAITING_BYTES = 4 * MAX_KEPT_LENGTH;
/** How often a stream says that the server is there. */
const PING_INTERVAL_MS = 15_000;

/** An event as it is sent. */
type KeptEvent = { seq: number; line: string };

/**
 * EventHub numbers the app's events, keeps the last ones, and sends them to every open stream.
 */
export class EventHub {
	private seq: number;
	private events: KeptEvent[];
	private keptLength: number;
	private streams: Set<ServerResponse>;
	private pingTimer: NodeJS.Timeout;

	/** Create the hub, without events or streams. */
	public constructor() {
		this.seq = 0;
		this.events = [];
		this.keptLength = 0;
		this.streams = new Set<ServerResponse>();
		this.pingTimer = setInterval(() => this.sendAll(toLine({ type: "ping" })), PING_INTERVAL_MS);
		// The server keeps the program running, not this.
		this.pingTimer.unref();
	}

	/** Get the number of the last event. */
	public getSeq(): number {
		return this.seq;
	}

	/**
	 * Send an event to every stream.
	 * @param data What happened, without secrets
	 */
	public publish(data: AppEventData): void {
		this.seq++;
		const line = toLine({ seq: this.seq, ...data });
		this.events.push({ seq: this.seq, line });
		this.keptLength += line.length;
		while (this.events.length > MAX_EVENTS || (this.keptLength > MAX_KEPT_LENGTH && this.events.length > 1)) {
			this.keptLength -= this.events.shift()?.line.length ?? 0;
		}
		this.sendAll(line);
	}

	/**
	 * Answer a request with the events after one, and those that come from now on.
	 * @param response The answer. It throws, with nothing sent, when too many streams are open
	 * @param after The number of the last event the page has
	 */
	public openStream(response: ServerResponse, after: number): void {
		if (this.streams.size >= MAX_STREAMS) {
			throw new AppError("too-many-streams", "The app is open in too many tabs. Close one of them.");
		}
		endUnreadConnection(response);
		response.writeHead(200, { ...COMMON_HEADERS, "Content-Type": "application/x-ndjson; charset=utf-8" });
		response.on("close", () => this.streams.delete(response));
		this.streams.add(response);
		response.flushHeaders();

		const firstSeq = this.events[0]?.seq ?? this.seq + 1;
		if (after > this.seq || after < firstSeq - 1) {
			this.send(response, toLine({ type: "reset", seq: this.seq }));
			return;
		}
		this.send(
			response,
			this.events
				.filter(({ seq }) => seq > after)
				.map(({ line }) => line)
				.join(""),
		);
	}

	/** Tell every stream that the app is closing, and end them all. */
	public close(): void {
		clearInterval(this.pingTimer);
		for (const response of this.streams) response.end(toLine({ type: "end" }));
		this.streams.clear();
	}

	/** Send a line to every stream. */
	private sendAll(line: string): void {
		for (const response of this.streams) this.send(response, line);
	}

	/**
	 * Send text to a stream, and end it when its reader has stopped reading.
	 * @param response The stream
	 * @param text Whole lines
	 */
	private send(response: ServerResponse, text: string): void {
		if (text) response.write(text);
		if (response.writableLength <= MAX_WAITING_BYTES) return;
		this.streams.delete(response);
		response.destroy();
	}
}

/** Write an event as one line. JSON has no line breaks of its own. */
function toLine(event: AppEvent): string {
	return `${JSON.stringify(event)}\n`;
}

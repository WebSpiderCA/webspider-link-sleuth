import type { AppEvent } from "../types/app";
import type { ApiClient } from "./apiClient";

import { ApiError } from "./apiClient";

/** The server sends a "ping" every 15 seconds. After three without one, the connection is dead. */
const SILENCE_MS = 45_000;
/** The first and the longest wait before connecting again. Each is twice the one before. */
const FIRST_WAIT_MS = 500;
const LONGEST_WAIT_MS = 10_000;

/** How the page is connected. "closed" and "no-session" are ends: the page doesn't try again. */
export type Connection = "connecting" | "connected" | "lost" | "closed" | "no-session";

/** What the feed needs, and who hears of it. */
type FeedHandlers = {
	/** Reads all there is, before the first events. It resolves to the number of the last event that is in it. */
	load: () => Promise<number>;
	onEvent: (event: AppEvent) => void;
	/** Gets each change of the connection, with what went wrong when it is lost. */
	onConnection: (connection: Connection, message: string) => void;
};

/**
 * EventFeed keeps the page up to date: it reads the stream of events, and connects again when that breaks.
 */
export class EventFeed {
	private client: Pick<ApiClient, "connect" | "openStream">;
	private handlers: FeedHandlers;
	/** The last event that is known, or null before the first load. */
	private seq: number | null;
	private waitMs: number;
	/** Ends the wait before the next try. */
	private wake: (() => void) | null;

	/**
	 * Create the feed.
	 * @param client Connects, and opens the stream
	 * @param handlers Get what comes
	 */
	public constructor(client: Pick<ApiClient, "connect" | "openStream">, handlers: FeedHandlers) {
		this.client = client;
		this.handlers = handlers;
		this.seq = null;
		this.waitMs = FIRST_WAIT_MS;
		this.wake = null;
	}

	/**
	 * Connect, and stay connected.
	 * @return A promise that resolves when that has come to an end: the app is closed, or doesn't know this page
	 */
	public async run(): Promise<void> {
		// Without a limit on purpose: the app can come back at any time, and the wait grows.
		for (;;) {
			try {
				if (this.seq === null) {
					await this.client.connect();
					this.seq = await this.handlers.load();
				}
				if (await this.readEvents(this.seq)) {
					this.handlers.onConnection("closed", "");
					return;
				}
				this.handlers.onConnection("lost", "");
			} catch (err) {
				const code = err instanceof ApiError ? err.getCode() : "no-answer";
				if (code === "no-session" || code === "bad-code") {
					this.handlers.onConnection("no-session", "");
					return;
				}
				if (code === "closing") {
					this.handlers.onConnection("closed", "");
					return;
				}
				// "no-answer" needs no words of its own.
				this.handlers.onConnection("lost", err instanceof ApiError && code !== "no-answer" ? err.message : "");
			}
			await this.pause();
		}
	}

	/** Try to connect now, when the feed waits before its next try. */
	public retryNow(): void {
		this.wake?.();
	}

	/**
	 * Read events until the stream ends.
	 * @param after The last event that is known
	 * @return A promise that resolves to true when the app said that it closes, and false when the stream just ended. It
	 * rejects when the stream broke, or nothing came for too long
	 */
	private async readEvents(after: number): Promise<boolean> {
		const stopper = new AbortController();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const restartTimer = (): void => {
			clearTimeout(timer);
			timer = setTimeout(() => stopper.abort(), SILENCE_MS);
		};
		restartTimer();
		try {
			const reader = (await this.client.openStream(after, stopper.signal)).getReader();
			this.waitMs = FIRST_WAIT_MS;
			this.handlers.onConnection("connected", "");
			const decoder = new TextDecoder();
			let text = "";
			for (;;) {
				const { value, done } = await reader.read();
				if (done) return false;
				restartTimer();
				const lines = (text + decoder.decode(value, { stream: true })).split("\n");
				text = lines.pop() ?? "";
				for (const line of lines) {
					const event = JSON.parse(line) as AppEvent;
					if (event.type === "end") return true;
					if ("seq" in event) this.seq = event.seq;
					this.handlers.onEvent(event);
				}
			}
		} finally {
			clearTimeout(timer);
			stopper.abort();
		}
	}

	/** Wait before the next try, longer each time. */
	private async pause(): Promise<void> {
		await new Promise<void>((resolve) => {
			const timer = setTimeout(resolve, this.waitMs);
			this.wake = () => {
				clearTimeout(timer);
				resolve();
			};
		});
		this.wake = null;
		this.waitMs = Math.min(this.waitMs * 2, LONGEST_WAIT_MS);
	}
}

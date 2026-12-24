import type { Logger } from "../types/logger";
import type { SiteDelay } from "./siteDelay";

import { formatDuration } from "./format";
import { PlaceLimit } from "./placeLimit";

/** The most requests at once to one host that isn't the user's own site. A browser makes six. */
const MAX_REQUESTS_PER_OTHER_HOST = 2;

/** How long a host that answers "too many requests" is left alone when it doesn't say how long it wants. */
const DEFAULT_PAUSE_MS = 5000;
/** The shortest such pause, also when the host asks for less. */
const MIN_PAUSE_MS = 1000;
/** The longest such pause. A host that asks for more isn't waited for: its links count as blocked. */
const MAX_PAUSE_MS = 60_000;
/** The most pauses for one host, so that a site with hundreds of links to it doesn't take hours. */
const MAX_PAUSES_PER_HOST = 3;
/** The delay between two requests to a host, once it has said that there were too many. */
const DELAY_AFTER_REFUSAL_MS = 1000;

/** `Retry-After` counts in seconds. */
const MS_PER_SECOND = 1000;
/** A `Retry-After` in seconds. Otherwise it is a date. */
const SECONDS_PATTERN = /^\d+$/;

type SiteAccessOptions = {
	/** Cancels the crawl. */
	signal?: AbortSignal;
	/** The time in milliseconds, from any starting point. Tests replace it. */
	getNow?: () => number;
};

/** What is known about a host that said there were too many requests. */
type Refusals = { pauseCount: number; pausedUntil: number };

/**
 * SiteAccess decides when a request may start, so that a crawl is never a burden: it keeps each site's delay, makes few
 * requests at once to other people's hosts, and leaves a host alone that says there were too many.
 */
export class SiteAccess {
	private siteDelay: SiteDelay;
	private logger: Logger;
	private isOwnUrl: (url: URL) => boolean;
	private signal: AbortSignal | undefined;
	private getNow: () => number;
	private otherHosts: Map<string, PlaceLimit>;
	private refusals: Map<string, Refusals>;

	/**
	 * Create the access for one crawl.
	 * @param siteDelay The shortest time between two requests to one site
	 * @param logger Gets a line when a host is left alone for a while
	 * @param isOwnUrl Says which addresses belong to the site being crawled
	 * @param options What cancels the crawl, and the clock to use
	 */
	public constructor(
		siteDelay: SiteDelay,
		logger: Logger,
		isOwnUrl: (url: URL) => boolean,
		options: SiteAccessOptions = {},
	) {
		this.siteDelay = siteDelay;
		this.logger = logger;
		this.isOwnUrl = isOwnUrl;
		this.signal = options.signal;
		this.getNow = options.getNow ?? ((): number => performance.now());
		this.otherHosts = new Map<string, PlaceLimit>();
		this.refusals = new Map<string, Refusals>();
	}

	/**
	 * Make a request as soon as it is its turn.
	 * @param url The address it is for
	 * @param request Makes the request, at once
	 * @return A promise that settles as the request does, and rejects with the signal's reason when the crawl is cancelled
	 * before it started
	 */
	public async run<T>(url: URL, request: () => Promise<T>): Promise<T> {
		const waitAndRequest = async (): Promise<T> => {
			await this.siteDelay.wait(url);
			return request();
		};
		return this.isOwnUrl(url) ? waitAndRequest() : this.getHostLimit(url.hostname).run(waitAndRequest);
	}

	/**
	 * Leave a host alone for a while, after it answered that there were too many requests (429).
	 * @param url The address that got the answer
	 * @param headers The answer's headers
	 * @return True when the address may be tried again: its turn then comes after the pause. False when the host asks for
	 * a longer pause than is worth waiting for, or has had its share of them
	 */
	public pauseAfterRefusal(url: URL, headers: Readonly<Record<string, string>>): boolean {
		const host = url.hostname;
		const pauseMs = getPauseMs(headers);
		this.siteDelay.setCrawlDelay(url, DELAY_AFTER_REFUSAL_MS);
		if (pauseMs > MAX_PAUSE_MS) return false;

		const refusals = this.refusals.get(host) ?? { pauseCount: 0, pausedUntil: -Infinity };
		// Several requests that were on their way together get the same answer: that is one refusal.
		const isPaused = refusals.pausedUntil > this.getNow();
		if (!isPaused && refusals.pauseCount >= MAX_PAUSES_PER_HOST) return false;
		if (!isPaused) {
			refusals.pauseCount++;
			this.logger.info(`${host} says that there were too many requests. It gets none for ${formatDuration(pauseMs)}.`);
		}
		refusals.pausedUntil = Math.max(refusals.pausedUntil, this.getNow() + pauseMs);
		this.refusals.set(host, refusals);
		this.siteDelay.pause(url, pauseMs);
		return true;
	}

	/**
	 * Get the limit for a host that isn't the user's own.
	 * @param host The host name
	 * @return The limit, made the first time
	 */
	private getHostLimit(host: string): PlaceLimit {
		let limit = this.otherHosts.get(host);
		if (!limit) {
			limit = new PlaceLimit(MAX_REQUESTS_PER_OTHER_HOST, this.signal);
			this.otherHosts.set(host, limit);
		}
		return limit;
	}
}

/**
 * Get how long a host wants to be left alone.
 * @param headers The headers of its answer
 * @return Milliseconds, at least a second
 */
function getPauseMs(headers: Readonly<Record<string, string>>): number {
	const value = (headers["retry-after"] ?? "").trim();
	if (SECONDS_PATTERN.test(value)) return Math.max(MIN_PAUSE_MS, Number(value) * MS_PER_SECOND);
	// Counted from the host's own clock, when it gives it: this computer's may be wrong.
	const from = Date.parse(headers.date ?? "") || Date.now();
	const pauseMs = Date.parse(value) - from;
	return Number.isNaN(pauseMs) ? DEFAULT_PAUSE_MS : Math.max(MIN_PAUSE_MS, pauseMs);
}

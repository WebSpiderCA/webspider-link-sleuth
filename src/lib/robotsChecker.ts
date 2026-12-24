import type { RobotsDecision, RobotsFetch, RobotsResponse, RobotsRules } from "../types/robots";

import { sleep, waitOrCancel } from "./cancel";
import { getErrorMessage } from "./errors";
import { BrowserError } from "./pageClient";
import { isPathAllowed, parseRobots } from "./robotsParser";

/** Redirects to follow, the least RFC 9309 asks for (section 2.3.1.2). */
const MAX_REDIRECTS = 5;
/** How much of a file is read: 500 KiB, the least RFC 9309 allows (section 2.5). */
const MAX_ROBOTS_BYTES = 500 * 1024;
/** Tries before a file counts as unreachable, so that one bad moment doesn't skip a whole site. */
const MAX_ATTEMPTS = 2;
const RETRY_WAIT_MS = 1000;

/** HTTP 429: the site asks for fewer requests, so it isn't treated like the other 4xx answers. */
const HTTP_TOO_MANY_REQUESTS = 429;
// A status code's first digit says what kind of answer it is (RFC 9110, section 15).
const STATUS_CLASS_SIZE = 100;
const SUCCESS_CLASS = 2;
const REDIRECT_CLASS = 3;
const CLIENT_ERROR_CLASS = 4;

/** A file without rules: everything is allowed. */
const NO_RULES: RobotsRules = { rules: [], crawlDelayMs: 0 };

/** The outcome of reading one origin's robots.txt. */
type RobotsFile =
	| { isReachable: true; robots: RobotsRules }
	| {
			isReachable: false;
			status: number | null;
			error: string;
			/** Whether asking again is no use. */
			isFinal: boolean;
	  };

type RobotsCheckerOptions = {
	/** Allow everything and read no robots.txt (`--ignore-robots`). */
	isIgnored?: boolean;
	/** Cancels the crawl. */
	signal?: AbortSignal;
	/** Waits before a second try. Tests replace it. */
	sleep?: typeof sleep;
};

/**
 * Turn a robots.txt body into text. Past the size limit, the line that was cut in two is dropped: half a rule can block
 * far more than the whole one.
 * @param body The body as received
 * @return The text to parse
 */
function getRobotsText(body: Uint8Array): string {
	const text = new TextDecoder().decode(body.subarray(0, MAX_ROBOTS_BYTES));
	if (body.length <= MAX_ROBOTS_BYTES) return text;
	return text.slice(0, Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r")) + 1);
}

/**
 * Work out where a redirect leads.
 * @param response The redirect
 * @param from The address that answered with it
 * @return The next address, or null when there is none to follow
 */
function findRedirectTarget(response: RobotsResponse, from: string): string | null {
	if (!response.location || !URL.canParse(response.location, from)) return null;
	const target = new URL(response.location, from);
	return target.protocol === "http:" || target.protocol === "https:" ? target.href : null;
}

/**
 * RobotsChecker tells whether robots.txt lets a crawl request an address. It reads each origin's file once and keeps it
 * for the whole crawl.
 */
export class RobotsChecker {
	private fetchRobots: RobotsFetch;
	private isIgnored: boolean;
	private signal: AbortSignal | undefined;
	private sleep: typeof sleep;
	private files: Map<string, Promise<RobotsFile>>;

	/**
	 * Create a checker for one crawl.
	 * @param fetchRobots Makes the requests
	 * @param options Whether to ignore robots.txt, what cancels the crawl, and the sleep to use
	 */
	public constructor(fetchRobots: RobotsFetch, options: RobotsCheckerOptions = {}) {
		this.fetchRobots = fetchRobots;
		this.isIgnored = options.isIgnored ?? false;
		this.signal = options.signal;
		this.sleep = options.sleep ?? sleep;
		this.files = new Map<string, Promise<RobotsFile>>();
	}

	/**
	 * Check whether an address may be requested.
	 * @param url An http or https address
	 * @return A promise that resolves to the decision, and rejects with the signal's reason when the crawl is cancelled
	 */
	public async check(url: URL): Promise<RobotsDecision> {
		const file = this.isIgnored ? null : await this.getFile(url.origin);
		// Here, so that it also holds for a file read before the cancel.
		this.signal?.throwIfAborted();
		if (!file) return { isAllowed: true };
		if (!file.isReachable) {
			return { isAllowed: false, reason: "unreachable", status: file.status, error: file.error };
		}
		return isPathAllowed(file.robots.rules, url) ? { isAllowed: true } : { isAllowed: false, reason: "rule" };
	}

	/**
	 * Get the crawl delay a site asks for.
	 * @param url An http or https address on the site
	 * @return A promise that resolves to milliseconds, 0 when the site asks for none or its file is unreachable, and
	 * rejects with the signal's reason when the crawl is cancelled
	 */
	public async getCrawlDelayMs(url: URL): Promise<number> {
		const file = this.isIgnored ? null : await this.getFile(url.origin);
		this.signal?.throwIfAborted();
		return file?.isReachable ? file.robots.crawlDelayMs : 0;
	}

	/**
	 * Get an origin's file, reading it the first time.
	 * @param origin Such as `https://example.com`
	 * @return A promise that resolves to the outcome, shared by everyone who asks
	 */
	private getFile(origin: string): Promise<RobotsFile> {
		let file = this.files.get(origin);
		if (!file) {
			file = this.loadFile(origin);
			this.files.set(origin, file);
			// A failure that says nothing about the site isn't kept: the next page asks again.
			file.catch(() => this.files.delete(origin));
		}
		return file;
	}

	/**
	 * Read an origin's file, trying again when it is unreachable, unless the site asks to be left alone.
	 * @param origin Such as `https://example.com`
	 * @return A promise that resolves to the last outcome
	 */
	private async loadFile(origin: string): Promise<RobotsFile> {
		let file = await this.requestFile(origin);
		for (let attempt = 2; attempt <= MAX_ATTEMPTS && !file.isReachable && !file.isFinal; attempt++) {
			await this.sleep(RETRY_WAIT_MS, this.signal);
			file = await this.requestFile(origin);
		}
		return file;
	}

	/**
	 * Request an origin's file once, following redirects.
	 * @param origin Such as `https://example.com`
	 * @return A promise that resolves to the outcome. It rejects only when the crawl is cancelled or the browser fails
	 */
	private async requestFile(origin: string): Promise<RobotsFile> {
		let address = `${origin}/robots.txt`;
		for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
			let response: RobotsResponse;
			try {
				this.signal?.throwIfAborted();
				response = await waitOrCancel(this.fetchRobots(address), this.signal);
			} catch (err) {
				// Cancelling can make the request itself fail. That says nothing about the site.
				this.signal?.throwIfAborted();
				// Nor does a failure of the browser itself.
				if (err instanceof BrowserError) throw err;
				const error = `robots.txt couldn't be read: ${getErrorMessage(err)}`;
				return { isReachable: false, status: null, error, isFinal: false };
			}

			const { status } = response;
			const statusClass = Math.floor(status / STATUS_CLASS_SIZE);
			if (statusClass === SUCCESS_CLASS)
				return { isReachable: true, robots: parseRobots(getRobotsText(response.body)) };
			if (statusClass === CLIENT_ERROR_CLASS && status !== HTTP_TOO_MANY_REQUESTS)
				return { isReachable: true, robots: NO_RULES };
			if (statusClass !== REDIRECT_CLASS) {
				const isFinal = response.isFinal ?? false;
				return { isReachable: false, status, error: `robots.txt couldn't be read: HTTP ${status}`, isFinal };
			}
			const target = findRedirectTarget(response, address);
			if (!target) break;
			address = target;
		}
		// Too many redirects, or one that leads nowhere: the same as having no file.
		return { isReachable: true, robots: NO_RULES };
	}
}

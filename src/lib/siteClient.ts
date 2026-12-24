import type { HttpLogin, RedirectHop } from "../types/browser";
import type { Answer, RequestFailure } from "../types/crawl";
import type { RobotsResponse } from "../types/robots";
import type { HttpAnswer, HttpClient } from "./httpClient";
import type { SiteAccess } from "./siteAccess";

import { sleep } from "./cancel";
import { getErrorMessage } from "./errors";
import { getRequestFailure, readBytes } from "./httpClient";
import { getUrlKey, parseHttpUrl } from "./url";

/** The statuses that lead to the address in `Location`, as in Chrome. */
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
/** The most redirects to follow. Chrome's limit too. */
const MAX_REDIRECTS = 20;
const HTTP_TOO_MANY_REQUESTS = 429;
/** The wait before a request whose connection broke is made again. */
const RETRY_WAIT_MS = 1000;

/** The longest wait for a robots.txt. Every page of a site waits for it. */
const ROBOTS_TIMEOUT_MS = 10_000;
/** How much of a robots.txt to download. The checker reads less, and must see when there is more. */
const MAX_ROBOTS_BYTES = 1024 * 1024;
const HTTP_REDIRECT_MIN = 300;
const NO_BYTES = new Uint8Array();

/** Who asks: what makes a request look like the browser's own. */
export type ClientIdentity = {
	userAgent: string;
	/** Such as "en-US". */
	lang: string;
	/** The site's login, sent to its origin only. */
	login?: HttpLogin;
	/** Get the user's `--header` values for an address: none when it isn't the site's own. */
	getOwnHeaders: (url: URL) => Record<string, string>;
	/** Get the browser's cookies for an address. */
	getCookies: (url: URL) => Promise<ReadonlyArray<{ name: string; value: string }>>;
};

type SiteClientOptions = {
	timeoutMs: number;
	/** Cancels the crawl. */
	signal?: AbortSignal;
	/** Waits before a second try. Tests replace it. */
	sleep?: typeof sleep;
};

type SiteRequest<T> = {
	method: "GET" | "HEAD";
	/** Shorter than the client's own, when it matters. */
	timeoutMs?: number;
	/** Whether a GET whose connection breaks is made once more. It is, unless this is false. */
	isRetried?: boolean;
	/** Reads what is needed of the last answer's body. Without it, no body is downloaded. */
	read?: (answer: HttpAnswer) => Promise<T>;
};

/** What came of a request, redirects included. */
export type SiteAnswer<T> = Answer & {
	/** What `read` gave, or null without an answer. */
	content: T | null;
	/** Why there was no answer, or null. */
	failure: RequestFailure | null;
};

/** The outcome of one step: an answer, or the reason why there was none. */
type Step<T> =
	| { status: number; headers: Record<string, string>; target: URL | null; content: T | null; durationMs: number }
	| { status: null; error: string; failure: RequestFailure; durationMs: number };

/** A cookie set on the way to an address. */
type PassingCookie = { host: string; name: string; value: string };

/**
 * SiteClient makes the requests of a crawl that don't open a page. It makes them as the browser would, one redirect at a
 * time, and each when its site's turn has come.
 */
export class SiteClient {
	private httpClient: HttpClient;
	private access: SiteAccess;
	private identity: ClientIdentity;
	private timeoutMs: number;
	private signal: AbortSignal | undefined;
	private sleep: typeof sleep;

	/**
	 * Create the client for one crawl.
	 * @param httpClient Makes the requests
	 * @param access Says when
	 * @param identity Who asks
	 * @param options The time limit, what cancels the crawl, and the sleep to use
	 */
	public constructor(httpClient: HttpClient, access: SiteAccess, identity: ClientIdentity, options: SiteClientOptions) {
		this.httpClient = httpClient;
		this.access = access;
		this.identity = identity;
		this.timeoutMs = options.timeoutMs;
		this.signal = options.signal;
		this.sleep = options.sleep ?? sleep;
	}

	/**
	 * Ask for an address, and follow its redirects. A GET whose connection breaks is made once more, and so is any request
	 * the site finds one too many.
	 * @param url The address
	 * @param request How to ask, and what to read of the answer
	 * @return A promise that resolves to what came of it, also when there was no answer or it broke off. It rejects when
	 * the crawl is cancelled, when the browser is gone, and when `read` fails for a reason of its own
	 */
	public async request<T = never>(url: URL, request: SiteRequest<T>): Promise<SiteAnswer<T>> {
		const redirects: RedirectHop[] = [];
		const cookies: PassingCookie[] = [];
		let durationMs = 0;
		let current = url;
		for (;;) {
			const step = await this.takeStep(current, request, cookies);
			durationMs += step.durationMs;
			const place = { finalUrl: getUrlKey(current), redirects, durationMs: Math.round(durationMs) };
			if (step.status === null) {
				const { error, failure } = step;
				return { ...place, status: null, headers: {}, contentType: "", error, failure, content: null };
			}

			const { status, headers, target, content } = step;
			const contentType = (headers["content-type"] ?? "").split(";", 1)[0].trim().toLowerCase();
			if (!target) return { ...place, status, headers, contentType, error: null, failure: null, content };
			if (redirects.length === MAX_REDIRECTS) {
				const error = `More than ${MAX_REDIRECTS} redirects`;
				return { ...place, status, headers, contentType, error, failure: "unreachable", content: null };
			}
			redirects.push({ url: place.finalUrl, status });
			cookies.push(...getSetCookies(headers, current.hostname));
			current = target;
		}
	}

	/**
	 * Read a robots.txt, for `RobotsChecker`, which follows the redirects itself.
	 * @param address The file's address
	 * @return A promise that resolves to the answer, and rejects when there was none
	 */
	public async fetchRobots(address: string): Promise<RobotsResponse> {
		const url = new URL(address);
		const timeoutMs = Math.min(ROBOTS_TIMEOUT_MS, this.timeoutMs);
		const headers = await this.getHeaders(url, []);
		return this.access.run(url, () =>
			this.httpClient.request({ url, method: "GET", headers, timeoutMs, signal: this.signal }, async (answer) => {
				if (answer.status === HTTP_TOO_MANY_REQUESTS) this.access.pauseAfterRefusal(url, answer.headers);
				return {
					status: answer.status,
					location: findLocation(answer),
					body:
						answer.status < HTTP_REDIRECT_MIN
							? await readBytes(answer.openBody(), MAX_ROBOTS_BYTES, timeoutMs)
							: NO_BYTES,
				};
			}),
		);
	}

	/**
	 * Ask for one address, without following a redirect, and ask again when that is worth it.
	 * @param url The address
	 * @param request How to ask, and what to read of the answer
	 * @param cookies What was set on the way here
	 * @return A promise that resolves to the outcome of the last try
	 */
	private async takeStep<T>(url: URL, request: SiteRequest<T>, cookies: readonly PassingCookie[]): Promise<Step<T>> {
		let canRetryBroken = request.method === "GET" && request.isRetried !== false;
		let canRetryRefused = true;
		for (;;) {
			const step = await this.tryStep(url, request, cookies);
			if (step.status === null && step.failure === "dropped" && canRetryBroken) {
				canRetryBroken = false;
				await this.sleep(RETRY_WAIT_MS, this.signal);
			} else if (step.status === HTTP_TOO_MANY_REQUESTS && canRetryRefused) {
				canRetryRefused = false;
				if (!this.access.pauseAfterRefusal(url, step.headers)) return step;
			} else {
				return step;
			}
		}
	}

	/**
	 * Ask for one address once.
	 * @param url The address
	 * @param request How to ask, and what to read of the answer
	 * @param cookies What was set on the way here
	 * @return A promise that resolves to the outcome
	 */
	private async tryStep<T>(
		url: URL,
		{ method, timeoutMs = this.timeoutMs, read }: SiteRequest<T>,
		cookies: readonly PassingCookie[],
	): Promise<Step<T>> {
		const headers = await this.getHeaders(url, cookies);
		return this.access.run(url, async () => {
			const startedAt = performance.now();
			const getDurationMs = (): number => performance.now() - startedAt;
			let isReading = false;
			try {
				const request = { url, method, headers, timeoutMs, signal: this.signal };
				return await this.httpClient.request(request, async (answer): Promise<Step<T>> => {
					const durationMs = getDurationMs();
					const { status, headers: answerHeaders } = answer;
					const location = REDIRECT_STATUSES.has(status) ? findLocation(answer) : null;
					if (location !== null && !URL.canParse(location, url)) throw new Error("It redirects to an invalid address");
					// An address that isn't for the web, such as one that opens an app, can't be followed.
					const target = location === null ? null : parseHttpUrl(location, url);
					isReading = target === null;
					const content = target || !read ? null : await read(answer);
					return { status, headers: answerHeaders, target, content, durationMs };
				});
			} catch (err) {
				this.signal?.throwIfAborted();
				const failure = getRequestFailure(err);
				// The connection is fine, so it is the reader's own failure, such as a full disk.
				if (isReading && failure === "unreachable") throw err;
				return { status: null, error: getErrorMessage(err), failure, durationMs: getDurationMs() };
			}
		});
	}

	/**
	 * Get a request's headers.
	 * @param url The address
	 * @param passing Cookies set on the way here
	 * @return A promise that resolves to the headers. The user's own win
	 */
	private async getHeaders(url: URL, passing: readonly PassingCookie[]): Promise<Record<string, string>> {
		const { userAgent, lang, login, getOwnHeaders, getCookies } = this.identity;
		const headers: Record<string, string> = { "user-agent": userAgent, accept: "*/*", "accept-language": lang };
		const cookies = new Map((await getCookies(url)).map(({ name, value }) => [name, value]));
		for (const { host, name, value } of passing) {
			if (url.hostname === host || url.hostname.endsWith(`.${host}`)) cookies.set(name, value);
		}
		if (cookies.size > 0) headers.cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
		if (login && login.origin === url.origin) {
			const token = Buffer.from(`${login.username}:${login.password}`).toString("base64");
			headers.authorization = `Basic ${token}`;
		}
		return { ...headers, ...getOwnHeaders(url) };
	}
}

/**
 * Find the address in an answer's `Location` header.
 * @param answer The answer
 * @return The address as the site wrote it, or null when there is none
 */
function findLocation({ headers }: HttpAnswer): string | null {
	// Node reads headers as Latin-1. Browsers take an address that isn't percent-encoded for UTF-8.
	return headers.location === undefined ? null : Buffer.from(headers.location, "latin1").toString("utf8");
}

/**
 * Get the cookies an answer sets. Some sites send the browser round until it brings one back.
 * @param headers The answer's headers
 * @param hostname The host that answered
 * @return The cookies, with the host they are for
 */
function getSetCookies(headers: Readonly<Record<string, string>>, hostname: string): PassingCookie[] {
	return (headers["set-cookie"] ?? "").split("\n").flatMap((line) => {
		const [pair, ...attributes] = line.split(";").map((part) => part.trim());
		const separator = pair.indexOf("=");
		if (separator < 1) return [];
		const domain = attributes.find((attribute) => /^domain=/i.test(attribute))?.replace(/^domain=\.?/i, "");
		const host = domain && hostname.endsWith(`.${domain.toLowerCase()}`) ? domain.toLowerCase() : hostname;
		return [{ host, name: pair.slice(0, separator), value: pair.slice(separator + 1) }];
	});
}

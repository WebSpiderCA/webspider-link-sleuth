import type { HttpLogin, RedirectHop } from "../types/browser";
import type { Answer, RequestFailure } from "../types/crawl";
import type { RobotsResponse } from "../types/robots";
import type { HttpAnswer, RequestClient } from "./httpClient";
import type { RedirectCookie } from "./redirectCookies";
import type { SiteAccess } from "./siteAccess";

import { sleep } from "./cancel";
import { getErrorMessage } from "./errors";
import { getRequestFailure, isChainIncomplete, readBytes } from "./httpClient";
import { BrowserError } from "./pageClient";
import { parseSetCookies, updateCookies } from "./redirectCookies";
import { getUrlKey, parseHttpUrl } from "./url";

/** The statuses that lead to the address in `Location`, as in Chrome. */
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
/** The most redirects to follow. Chrome's limit too. */
const MAX_REDIRECTS = 20;
/** The site asks for fewer requests. */
const HTTP_TOO_MANY_REQUESTS = 429;
/** The wait before a request whose connection broke is made again. */
const RETRY_WAIT_MS = 1000;

/** The longest wait for a robots.txt. Every page of a site waits for it. */
const ROBOTS_TIMEOUT_MS = 10_000;
/** How much of a robots.txt to download. The checker reads less, and must see when there is more. */
const MAX_ROBOTS_BYTES = 1024 * 1024;
/** From this status on, the answer has no rules: its body is left alone, and the checker gets an empty one. */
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
	/** Says whether a redirect may be followed. Otherwise it is the last answer. Without this, all are followed. */
	canFollow?: (target: URL) => Promise<boolean>;
};

/** What came of a request, redirects included. */
export type SiteAnswer<T> = Answer & {
	/** What `read` gave, or null without an answer. */
	content: T | null;
	/** What kind of `error` there was, or null without one. */
	failure: RequestFailure | null;
	/** Whether the browser asked for the last address, always with GET, because Node can't check its certificate. */
	isFromBrowser: boolean;
	/** Whether a redirect on the way names a part of the page itself: a browser goes there, not to the link's own. */
	hasFragment: boolean;
};

/** The outcome of one step: an answer, or the reason why there was none. */
type Step<T> = { durationMs: number; isFromBrowser: boolean } & (
	| { status: number; headers: Record<string, string>; target: URL | null; content: T | null }
	| { status: null; error: string; failure: RequestFailure }
);

/**
 * SiteClient makes the requests of a crawl that don't open a page. It makes them as the browser would, one redirect at a
 * time, and each when its site's turn has come. Node makes them, because the browser would download every file whole. Only
 * a site that Node refuses because its chain of certificates is incomplete is asked by the browser, which completes it.
 */
export class SiteClient {
	private httpClient: RequestClient;
	private pageClient: RequestClient;
	private access: SiteAccess;
	private identity: ClientIdentity;
	private timeoutMs: number;
	private signal: AbortSignal | undefined;
	private sleep: typeof sleep;
	/** The origins whose certificate Node can't check. Asking it again would only be one more request. */
	private browserOrigins: Set<string>;

	/**
	 * Create the client for one crawl.
	 * @param httpClient Makes the requests
	 * @param pageClient Makes those that only the browser can make
	 * @param access Says when
	 * @param identity Who asks
	 * @param options The time limit, what cancels the crawl, and the sleep to use
	 */
	public constructor(
		httpClient: RequestClient,
		pageClient: RequestClient,
		access: SiteAccess,
		identity: ClientIdentity,
		options: SiteClientOptions,
	) {
		this.httpClient = httpClient;
		this.pageClient = pageClient;
		this.access = access;
		this.identity = identity;
		this.timeoutMs = options.timeoutMs;
		this.signal = options.signal;
		this.sleep = options.sleep ?? sleep;
		this.browserOrigins = new Set<string>();
	}

	/**
	 * Ask for an address, and follow its redirects. A GET whose connection breaks is made once more, and so is any request
	 * the site finds one too many.
	 * @param url The address
	 * @param request How to ask, and what to read of the answer
	 * @return A promise that resolves to what came of it, also when there was no answer or it broke off. It rejects when
	 * the crawl is cancelled, when the browser is gone or fails, and when `read` fails for a reason of its own
	 */
	public async request<T = never>(url: URL, request: SiteRequest<T>): Promise<SiteAnswer<T>> {
		const redirects: RedirectHop[] = [];
		const cookies: RedirectCookie[] = [];
		let durationMs = 0;
		let current = url;
		let hasFragment = false;
		for (;;) {
			const step = await this.takeStep(current, request, cookies);
			durationMs += step.durationMs;
			const { isFromBrowser } = step;
			const finalUrl = getUrlKey(current);
			const place = { finalUrl, redirects, durationMs: Math.round(durationMs), isFromBrowser, hasFragment };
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
			if (request.canFollow && !(await request.canFollow(target))) {
				return { ...place, status, headers, contentType, error: null, failure: null, content: null };
			}
			redirects.push({ url: place.finalUrl, status });
			cookies.push(...parseSetCookies(headers["set-cookie"] ?? "", current));
			hasFragment ||= target.href.includes("#");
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
		return this.ask(url, (client) =>
			client.request({ url, method: "GET", headers, timeoutMs, signal: this.signal }, async (answer) => {
				const isRefused = answer.status === HTTP_TOO_MANY_REQUESTS;
				return {
					status: answer.status,
					isFinal: isRefused && !this.access.pauseAfterRefusal(url, answer.headers),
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
	private async takeStep<T>(url: URL, request: SiteRequest<T>, cookies: readonly RedirectCookie[]): Promise<Step<T>> {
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
		cookies: readonly RedirectCookie[],
	): Promise<Step<T>> {
		const headers = await this.getHeaders(url, cookies);
		let startedAt = performance.now();
		const getDurationMs = (): number => performance.now() - startedAt;
		let isReading = false;
		let isFromBrowser = false;
		const readStep = async (answer: HttpAnswer): Promise<Step<T>> => {
			const durationMs = getDurationMs();
			const { status, headers: answerHeaders } = answer;
			const location = REDIRECT_STATUSES.has(status) ? findLocation(answer) : null;
			if (location !== null && !URL.canParse(location, url)) throw new Error("It redirects to an invalid address");
			// An address that isn't for the web, such as one that opens an app, can't be followed.
			const target = location === null ? null : parseHttpUrl(location, url);
			isReading = target === null;
			const content = target || !read ? null : await read(answer);
			return { status, headers: answerHeaders, target, content, durationMs, isFromBrowser };
		};
		try {
			return await this.ask(url, (client) => {
				startedAt = performance.now();
				isFromBrowser = client === this.pageClient;
				return client.request({ url, method, headers, timeoutMs, signal: this.signal }, readStep);
			});
		} catch (err) {
			this.signal?.throwIfAborted();
			if (err instanceof BrowserError) throw err;
			const failure = getRequestFailure(err);
			// The connection is fine, so it is the reader's own failure, such as a full disk.
			if (isReading && failure === "unreachable") throw err;
			return { status: null, error: getErrorMessage(err), failure, durationMs: getDurationMs(), isFromBrowser };
		}
	}

	/**
	 * Make a request when it is its turn: with Node, or with the browser when only that can check the site's certificate.
	 * @param url The address
	 * @param send Makes the request with the client it gets. It is called again when the first client can't do it
	 * @return A promise that settles as the request does
	 */
	private async ask<T>(url: URL, send: (client: RequestClient) => Promise<T>): Promise<T> {
		if (!this.browserOrigins.has(url.origin)) {
			try {
				return await this.access.run(url, () => send(this.httpClient));
			} catch (err) {
				if (!isChainIncomplete(err)) throw err;
				this.browserOrigins.add(url.origin);
			}
		}
		return this.access.run(url, () => send(this.pageClient));
	}

	/**
	 * Get a request's headers.
	 * @param url The address
	 * @param passing Cookies set on the way here
	 * @return A promise that resolves to the headers. The user's own win
	 */
	private async getHeaders(url: URL, passing: readonly RedirectCookie[]): Promise<Record<string, string>> {
		const { userAgent, lang, login, getOwnHeaders, getCookies } = this.identity;
		const headers: Record<string, string> = { "user-agent": userAgent, accept: "*/*", "accept-language": lang };
		const cookies = new Map((await getCookies(url)).map(({ name, value }) => [name, value]));
		updateCookies(cookies, passing, url);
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

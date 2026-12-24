import type { SiteCertificate } from "./certificates";
import type { IncomingHttpHeaders, IncomingMessage, Server, ServerResponse } from "node:http";
import type { Server as HttpsServer } from "node:https";
import type { AddressInfo } from "node:net";

import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";

/** Only this computer can reach the site. */
const HOST = "127.0.0.1";
/** The same server under another name, so to the tool another site. */
const OTHER_HOST = "localhost";
const HTML_TYPE = "text/html; charset=utf-8";
/** A range such as "bytes=0-99", "bytes=100-" or "bytes=-100". */
const RANGE_PATTERN = /^bytes=(\d*)-(\d*)$/;

/** What an address answers. Without anything set: 200, no body. */
export type FixtureAnswer = {
	status?: number;
	/** The content type. A text body is HTML in UTF-8 when it is left out; "" sends none at all. */
	type?: string;
	headers?: Record<string, string>;
	/** A text is sent as UTF-8. For an older character set, give the bytes, and the set in `type`. */
	body?: string | Buffer;
	/** Answer with a redirect to this address: status 302 unless `status` is set. */
	redirectTo?: string;
	/** Wait this long before answering, in milliseconds. */
	delayMs?: number;
	/** Wait this long in the middle of the body, in milliseconds. */
	bodyDelayMs?: number;
	/** What HEAD gets instead, such as 405 for a server that refuses it. */
	headStatus?: number;
	/** Don't tell how long the body is. */
	hasNoLength?: boolean;
	/** Answer a `Range` request with that part of the body. */
	hasRanges?: boolean;
	/** Close the connection: "before" the answer, or in the "middle" of the body. */
	drop?: "before" | "middle";
};

/** A page's HTML, an answer, or a function that makes one for each request. */
export type FixturePage = string | FixtureAnswer | ((request: FixtureRequest) => string | FixtureAnswer);

/** A request the site got. */
export type FixtureRequest = {
	method: string;
	/** The path with its query. */
	path: string;
	/** The host name it was asked by: 127.0.0.1 or localhost. */
	host: string;
	headers: IncomingHttpHeaders;
	/** When it came, on `performance.now()`'s clock. */
	at: number;
};

/**
 * Start a site for one test file. It answers 404 until addresses are added.
 * @param certificate Makes it an https site. Without it, the site is http
 * @return A promise that resolves to the site, which the test must close
 */
export async function startFixtureSite(certificate?: SiteCertificate): Promise<FixtureSite> {
	const site = new FixtureSite(certificate);
	await site.start();
	return site;
}

/**
 * FixtureSite is a web server on this computer that answers as a test tells it to, and remembers what it was asked.
 */
export class FixtureSite {
	private server: Server | HttpsServer;
	private scheme: string;
	private port: number;
	private pages: Map<string, FixturePage>;
	private received: FixtureRequest[];
	private timers: Set<NodeJS.Timeout>;

	public constructor(certificate?: SiteCertificate) {
		const answer = (request: IncomingMessage, response: ServerResponse): void => this.handleRequest(request, response);
		this.server = certificate ? createHttpsServer(certificate, answer) : createServer(answer);
		this.scheme = certificate ? "https" : "http";
		this.port = 0;
		this.pages = new Map<string, FixturePage>();
		this.received = [];
		this.timers = new Set<NodeJS.Timeout>();
	}

	/**
	 * Start listening on a free port.
	 * @return A promise that resolves when the site can be asked
	 */
	public async start(): Promise<void> {
		await new Promise<void>((resolve, reject) => {
			this.server.once("error", reject);
			this.server.listen(0, HOST, resolve);
		});
		this.port = (this.server.address() as AddressInfo).port;
	}

	/**
	 * Add an address, or change what it answers.
	 * @param path The path, with a query when only that one should match
	 * @param page What it answers
	 */
	public add(path: string, page: FixturePage): void {
		this.pages.set(path, page);
	}

	/** Get the network address the server listens on: "::" or "0.0.0.0" would be all of the computer's. */
	public getListenAddress(): string {
		return (this.server.address() as AddressInfo).address;
	}

	/** Get the full address of a path on the site. */
	public getUrl(path: string): string {
		return `${this.scheme}://${HOST}:${this.port}${path}`;
	}

	/** Get the full address of a path under the site's other name, which counts as another site. */
	public getOtherSiteUrl(path: string): string {
		return `${this.scheme}://${OTHER_HOST}:${this.port}${path}`;
	}

	/**
	 * Get what the site was asked, in order.
	 * @param path Only requests for this path. All of them when it is left out
	 * @return The requests
	 */
	public getRequests(path?: string): FixtureRequest[] {
		return this.received.filter((request) => path === undefined || request.path === path);
	}

	/** Forget the requests so far. */
	public clearRequests(): void {
		this.received = [];
	}

	/**
	 * Stop the site, unfinished answers included.
	 * @return A promise that resolves when its port is free again
	 */
	public async close(): Promise<void> {
		for (const timer of this.timers) clearTimeout(timer);
		const closing = new Promise<void>((resolve) => this.server.close(() => resolve()));
		this.server.closeAllConnections();
		await closing;
	}

	/**
	 * Remember a request and answer it.
	 * @param message The request
	 * @param response Its answer
	 */
	private handleRequest(message: IncomingMessage, response: ServerResponse): void {
		const request: FixtureRequest = {
			method: message.method ?? "GET",
			path: message.url ?? "/",
			host: (message.headers.host ?? "").split(":", 1)[0],
			headers: message.headers,
			at: performance.now(),
		};
		this.received.push(request);

		const page = this.pages.get(request.path) ?? this.pages.get(request.path.split("?", 1)[0]);
		const made = typeof page === "function" ? page(request) : page;
		const answer = typeof made === "string" ? { body: made } : (made ?? { status: 404, body: "<h1>Not found</h1>" });
		this.wait(answer.delayMs, () => this.sendAnswer(request, answer, response));
	}

	/**
	 * Send an answer.
	 * @param request The request
	 * @param answer What to answer
	 * @param response Where to send it
	 */
	private sendAnswer(request: FixtureRequest, answer: FixtureAnswer, response: ServerResponse): void {
		if (answer.drop === "before") {
			response.destroy();
			return;
		}
		const isHead = request.method === "HEAD";
		if (isHead && answer.headStatus !== undefined) {
			response.writeHead(answer.headStatus).end();
			return;
		}

		let body = Buffer.from(answer.body ?? "");
		let status = answer.status ?? (answer.redirectTo === undefined ? 200 : 302);
		const headers: Record<string, string> = {};
		const type = answer.type ?? (typeof answer.body === "string" ? HTML_TYPE : "");
		if (type) headers["content-type"] = type;
		if (answer.redirectTo !== undefined) headers.location = answer.redirectTo;
		if (answer.hasRanges) {
			headers["accept-ranges"] = "bytes";
			const range = findRange(request.headers.range, body.length);
			if (range) {
				status = 206;
				headers["content-range"] = `bytes ${range.start}-${range.end - 1}/${body.length}`;
				body = body.subarray(range.start, range.end);
			}
		}
		// 204 (no content) and 304 (not modified) have no body, so no length either.
		if (status !== 204 && status !== 304 && !answer.hasNoLength) headers["content-length"] = String(body.length);
		response.writeHead(status, { ...headers, ...answer.headers });

		if (isHead || (answer.drop === undefined && answer.bodyDelayMs === undefined)) {
			response.end(isHead ? undefined : body);
			return;
		}
		const middle = Math.floor(body.length / 2);
		response.write(body.subarray(0, middle), () => {
			if (answer.drop === "middle") response.destroy();
			else this.wait(answer.bodyDelayMs, () => response.end(body.subarray(middle)));
		});
	}

	/**
	 * Do something later, unless the site is closed first.
	 * @param ms How long to wait. Without it, there is no wait at all
	 * @param action What to do
	 */
	private wait(ms: number | undefined, action: () => void): void {
		if (ms === undefined) {
			action();
			return;
		}
		const timer = setTimeout(() => {
			this.timers.delete(timer);
			action();
		}, ms);
		this.timers.add(timer);
	}
}

/**
 * Find the part of a body a request asks for.
 * @param header The `Range` header
 * @param length The body's length
 * @return Where the part starts and ends (not included), or null to send the whole body
 */
function findRange(header: string | undefined, length: number): { start: number; end: number } | null {
	const [, first, last] = RANGE_PATTERN.exec(header ?? "") ?? [];
	if (!first && !last) return null;
	const start = first ? Number(first) : Math.max(0, length - Number(last));
	const end = first && last ? Math.min(length, Number(last) + 1) : length;
	return start < end ? { start, end } : null;
}

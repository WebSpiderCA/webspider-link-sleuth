import type { RequestFailure } from "../types/crawl";
import type { ClientRequest, IncomingMessage, RequestOptions } from "node:http";
import type { Readable } from "node:stream";

import { Agent as HttpAgent, request as startHttpRequest } from "node:http";
import { Agent as HttpsAgent, request as startHttpsRequest } from "node:https";
import { pipeline } from "node:stream";
import { createSecureContext, getCACertificates } from "node:tls";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

import { formatQuantity } from "./format";
import { isRecord } from "./typeGuards";

/** The most header bytes an answer may have. Chrome's limit too; Node's own is 16 KiB, which some cookies pass. */
const MAX_HEADER_BYTES = 256 * 1024;
/** The compressions a request offers. Not deflate, which this client can undo too: servers don't agree on what it is. */
const ACCEPT_ENCODING = "gzip, br";

/** Error codes that mean that the connection broke, or that looking up the host failed for now. */
const DROPPED_CODES: ReadonlySet<string> = new Set([
	"ECONNRESET",
	"ECONNABORTED",
	"EPIPE",
	"EAI_AGAIN",
	"ERR_STREAM_PREMATURE_CLOSE",
]);
/** The start of the codes for an answer that isn't HTTP, or whose compression is broken (gzip, then Brotli). */
const GARBLED_CODE_PATTERN = /^(?:HPE_|Z_|ERR__)/;
const TIMEOUT_CODE = "ETIMEDOUT";
/**
 * Error codes for a certificate that nothing links to a trusted one: OpenSSL's names. Mostly the site forgot to send the
 * certificate in between, which browsers then fetch themselves. A certificate that is expired, self-signed or for another
 * name has codes of its own.
 */
const INCOMPLETE_CHAIN_CODES: ReadonlySet<string> = new Set([
	"UNABLE_TO_VERIFY_LEAF_SIGNATURE",
	"UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
	"UNABLE_TO_GET_ISSUER_CERT",
]);

/** One request. */
export type HttpRequest = {
	url: URL;
	method: "GET" | "HEAD";
	/** The client adds only those that HTTP itself needs. */
	headers: Readonly<Record<string, string>>;
	/** The longest wait for the answer to begin, and for each next piece of it, in milliseconds. */
	timeoutMs: number;
	/** Cancels the crawl. */
	signal?: AbortSignal;
};

/** An answer whose body hasn't been read yet. */
export type HttpAnswer = {
	status: number;
	/** Names are in lower case. The values of a repeated header are joined. */
	headers: Record<string, string>;
	/**
	 * Start reading the body. Without this call it isn't downloaded.
	 * @param isRaw Whether to leave the body's compression as it is
	 * @return The body with its compression undone. It fails when the connection breaks or nothing comes in time
	 */
	openBody: (isRaw?: boolean) => Readable;
};

/** What makes a request. */
export type RequestClient = {
	request: <T>(request: HttpRequest, read: (answer: HttpAnswer) => Promise<T>) => Promise<T>;
};

/** RequestError says why a request got no answer, when there is no code for it. */
export class RequestError extends Error {
	public readonly failure: RequestFailure;

	/**
	 * Create the error.
	 * @param message What went wrong
	 * @param failure What kind of failure it is
	 * @param options The error behind it
	 */
	public constructor(message: string, failure: RequestFailure, options?: ErrorOptions) {
		super(message, options);
		this.failure = failure;
	}
}

/** A time limit that ran out, with the code Node uses for one of its own. */
class HttpTimeoutError extends Error {
	public readonly code = TIMEOUT_CODE;
}

/**
 * HttpClient makes requests with Node's own HTTP client. Playwright's downloads every body whole, which costs the
 * checked site a download for each link to a large file.
 */
export class HttpClient implements RequestClient {
	private ignoreHttpsErrors: boolean;
	private httpAgent: HttpAgent;
	/** Null until the first https request: reading the computer's certificates takes a moment. */
	private httpsAgent: HttpsAgent | null;

	/**
	 * Create a client for one crawl.
	 * @param options Whether to accept bad certificates (`--ignore-https-errors`)
	 */
	public constructor({ ignoreHttpsErrors = false }: { ignoreHttpsErrors?: boolean } = {}) {
		this.ignoreHttpsErrors = ignoreHttpsErrors;
		this.httpAgent = new HttpAgent({ keepAlive: true });
		this.httpsAgent = null;
	}

	/**
	 * Make one request. Redirects aren't followed, and a status such as 404 is an answer like any other.
	 * @param request The request
	 * @param read Gets the answer as soon as its headers are there. The connection ends when it is done, so what it hasn't
	 * read of the body is never downloaded
	 * @return A promise that resolves to what `read` gives. It rejects when there was no answer, and with the signal's
	 * reason when the crawl is cancelled
	 */
	public async request<T>(request: HttpRequest, read: (answer: HttpAnswer) => Promise<T>): Promise<T> {
		const { timeoutMs, signal } = request;
		signal?.throwIfAborted();
		const clientRequest = this.startRequest(request);
		let message: IncomingMessage | null = null;
		const cancel = (): void => void clientRequest.destroy();
		signal?.addEventListener("abort", cancel, { once: true });
		const timer = setTimeout(() => clientRequest.destroy(new HttpTimeoutError(getTimeoutText(timeoutMs))), timeoutMs);
		try {
			const answer = await waitForAnswer(clientRequest);
			message = answer;
			clearTimeout(timer);
			return await read({
				status: answer.statusCode ?? 0,
				headers: getHeaders(answer),
				openBody: (isRaw = false) => openBody(answer, clientRequest, timeoutMs, isRaw),
			});
		} catch (err) {
			signal?.throwIfAborted();
			throw err;
		} finally {
			clearTimeout(timer);
			signal?.removeEventListener("abort", cancel);
			// A connection whose answer has all come can be used again.
			if (message && (request.method === "HEAD" || message.complete)) message.resume();
			else clientRequest.destroy();
		}
	}

	/** End the connections that are kept open. */
	public close(): void {
		this.httpAgent.destroy();
		this.httpsAgent?.destroy();
	}

	/**
	 * Send a request.
	 * @param request The request
	 * @return Node's request, on its way
	 */
	private startRequest({ url, method, headers }: HttpRequest): ClientRequest {
		const options: RequestOptions = {
			method,
			headers: { "accept-encoding": ACCEPT_ENCODING, ...headers },
			maxHeaderSize: MAX_HEADER_BYTES,
			// Browsers forgive headers that break the rules, so a page with one isn't broken.
			insecureHTTPParser: true,
		};
		if (url.protocol !== "https:") return startHttpRequest(url, { ...options, agent: this.httpAgent }).end();
		return startHttpsRequest(url, { ...options, agent: this.getHttpsAgent() }).end();
	}

	/**
	 * Get what opens https connections. It trusts Node's list of certificates and the computer's, which Chrome uses too:
	 * without the second, every file of a company's own site would look broken, although its pages open.
	 * @return The agent, made the first time
	 */
	private getHttpsAgent(): HttpsAgent {
		this.httpsAgent ??= new HttpsAgent({
			keepAlive: true,
			rejectUnauthorized: !this.ignoreHttpsErrors,
			// Made once: reading the list again for each connection would take longer than the connection.
			secureContext: createSecureContext({
				ca: [...getCACertificates("default"), ...getCACertificates("system")],
			}),
		});
		return this.httpsAgent;
	}
}

/**
 * Tell why a request got no answer.
 * @param err What the request failed with
 * @return Whether the same request may work later ("dropped", "timeout") or not ("unreachable")
 */
export function getRequestFailure(err: unknown): RequestFailure {
	if (err instanceof RequestError) return err.failure;
	const code = getCode(err);
	if (code === TIMEOUT_CODE) return "timeout";
	return DROPPED_CODES.has(code) || GARBLED_CODE_PATTERN.test(code) ? "dropped" : "unreachable";
}

/**
 * Check whether a request failed only because the site doesn't send all certificates between its own and a trusted one.
 * Browsers find the missing ones, and Node doesn't. It can also be that there is no trusted one: only a browser can tell.
 * @param err What the request failed with
 * @return True when a browser may get an answer
 */
export function isChainIncomplete(err: unknown): boolean {
	return INCOMPLETE_CHAIN_CODES.has(getCode(err));
}

/**
 * Read a body into memory.
 * @param body The body
 * @param maxBytes The most to keep. The rest isn't downloaded
 * @param timeoutMs The longest time for all of it, however steadily it comes, in milliseconds
 * @return A promise that resolves to the first bytes, at most that many and one more when there is more. It rejects when
 * the body breaks off or takes too long
 */
export async function readBytes(body: Readable, maxBytes: number, timeoutMs: number): Promise<Buffer> {
	const pieces: Buffer[] = [];
	let length = 0;
	const error = new HttpTimeoutError(
		`The answer didn't arrive whole within ${formatQuantity(timeoutMs / 1000, "second")}`,
	);
	const timer = setTimeout(() => body.destroy(error), timeoutMs);
	try {
		for await (const piece of body as AsyncIterable<Buffer>) {
			pieces.push(piece);
			length += piece.length;
			if (length > maxBytes) break;
		}
	} finally {
		clearTimeout(timer);
	}
	return Buffer.concat(pieces).subarray(0, maxBytes + 1);
}

/**
 * Wait for an answer's headers.
 * @param request The request
 * @return A promise that resolves to the answer, and rejects when the request fails
 */
function waitForAnswer(request: ClientRequest): Promise<IncomingMessage> {
	return new Promise((resolve, reject) => {
		request.once("response", (message) => {
			// Ending the connection before the body is there is an error to Node. Whoever reads the body gets it too.
			message.on("error", () => {});
			resolve(message);
		});
		// Not `once`: a request can fail again after its answer, and an error nobody hears ends the program.
		request.on("error", reject);
	});
}

/**
 * Get an answer's headers, each as one text.
 * @param message The answer
 * @return The headers, with their names in lower case. Cookies are one a line, since they can hold commas
 */
function getHeaders(message: IncomingMessage): Record<string, string> {
	return Object.fromEntries(
		Object.entries(message.headers).map(([name, value]) => [
			name,
			Array.isArray(value) ? value.join("\n") : (value ?? ""),
		]),
	);
}

/**
 * Start reading an answer's body.
 * @param message The answer
 * @param request Its request
 * @param timeoutMs The longest wait for each next piece
 * @param isRaw Whether to leave its compression as it is
 * @return The body, otherwise with its compression undone
 */
function openBody(message: IncomingMessage, request: ClientRequest, timeoutMs: number, isRaw: boolean): Readable {
	request.setTimeout(timeoutMs, () => message.destroy(new HttpTimeoutError(getTimeoutText(timeoutMs))));
	const decoder = isRaw ? null : findDecoder(message.headers["content-encoding"]);
	if (!decoder) return message;
	// It can fail before anybody reads it, and an error nobody hears ends the program.
	decoder.on("error", () => {});
	return pipeline(message, decoder, () => {
		/* The error reaches whoever reads the decoder. */
	});
}

/**
 * Find what undoes a compression.
 * @param encoding The `Content-Encoding` header
 * @return A stream to send the body through, or null when it isn't compressed, or in a way nobody asked for
 */
function findDecoder(encoding: string | undefined): ReturnType<typeof createGunzip | typeof createInflate> | null {
	switch (encoding?.trim().toLowerCase()) {
		case "gzip":
		case "x-gzip":
			return createGunzip();
		case "deflate":
			return createInflate();
		case "br":
			return createBrotliDecompress();
		default:
			return null;
	}
}

/** Get the code of a failure, or "" when it has none. */
function getCode(err: unknown): string {
	return isRecord(err) ? String(err.code ?? "") : "";
}

/** Say how long there was no answer. */
function getTimeoutText(timeoutMs: number): string {
	return `No answer within ${formatQuantity(timeoutMs / 1000, "second")}`;
}

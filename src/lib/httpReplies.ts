import type { AppErrorCode, AppErrorReply } from "../types/app";
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";

import { isRecord } from "./typeGuards";

/** The most bytes in a command's body. Twenty long addresses and a hundred patterns are a tenth of it. */
export const MAX_BODY_BYTES = 256 * 1024;

/** The HTTP status of each error. */
const ERROR_STATUSES: Readonly<Record<AppErrorCode, number>> = {
	"bad-request": 400,
	"bad-setting": 400,
	"bad-folder": 400,
	"no-session": 401,
	forbidden: 403,
	"bad-code": 403,
	"not-found": 404,
	"wrong-method": 405,
	"wrong-status": 409,
	"folder-in-use": 409,
	"picker-open": 409,
	"not-available": 409,
	"too-large": 413,
	"wrong-type": 415,
	"too-many-jobs": 429,
	"too-many-streams": 429,
	"server-error": 500,
	closing: 503,
};
const SERVER_ERROR_TEXT = "Something went wrong in the app. Its log says what.";

/**
 * What every reply of both servers has: no guessing of types, no copy kept, no address told to other sites, and no use of
 * it as a part of theirs.
 */
export const COMMON_HEADERS: Readonly<Record<string, string>> = {
	"X-Content-Type-Options": "nosniff",
	"Cache-Control": "no-store",
	"Referrer-Policy": "no-referrer",
	"Cross-Origin-Resource-Policy": "same-origin",
};

/** AppError says why a request is refused, for the page and for the person at it. */
export class AppError extends Error {
	private code: AppErrorCode;
	private field: string | undefined;

	/**
	 * Create the error.
	 * @param code What kind of refusal it is
	 * @param message One or two sentences to show, without secrets
	 * @param field Which part of the request is wrong
	 */
	public constructor(code: AppErrorCode, message: string, field?: string) {
		super(message);
		this.name = "AppError";
		this.code = code;
		this.field = field;
	}

	/** Get what kind of refusal it is. */
	public getCode(): AppErrorCode {
		return this.code;
	}

	/** Get the HTTP status to answer with. */
	public getStatus(): number {
		return ERROR_STATUSES[this.code];
	}

	/** Get the body to answer with. */
	public getReply(): AppErrorReply {
		return {
			error: { code: this.code, message: this.message, ...(this.field !== undefined && { field: this.field }) },
		};
	}
}

/**
 * Answer a request with a whole body.
 * @param response The answer
 * @param status Its HTTP status
 * @param body Its body
 * @param headers Its type, and what else it needs. They replace the common ones
 */
export function sendBody(
	response: ServerResponse,
	status: number,
	body: string | Buffer,
	headers: OutgoingHttpHeaders,
): void {
	endUnreadConnection(response);
	response.writeHead(status, { ...COMMON_HEADERS, "Content-Length": Buffer.byteLength(body), ...headers });
	response.end(body);
}

/** Check whether a request has a body that nobody has read to its end. */
function hasUnreadBody(request: IncomingMessage): boolean {
	const { "content-length": length, "transfer-encoding": encoding } = request.headers;
	return !request.readableEnded && (encoding !== undefined || Number(length ?? 0) > 0);
}

/**
 * End the connection once an answer is sent, when the request has a body that nobody has read: what is left of it isn't
 * read either. Every answer needs this before its headers are written.
 * @param response The answer
 */
export function endUnreadConnection(response: ServerResponse): void {
	if (hasUnreadBody(response.req)) endConnection(response);
}

/**
 * End the connection once a refusal is sent. Another website could otherwise keep all of them open with requests that are
 * refused, and the app's own page would get none.
 * @param response The answer, before it is sent
 */
export function endConnection(response: ServerResponse): void {
	response.setHeader("Connection", "close");
}

/**
 * Answer a request with JSON.
 * @param response The answer
 * @param status Its HTTP status
 * @param value Plain data
 */
export function sendJson(response: ServerResponse, status: number, value: unknown): void {
	sendBody(response, status, JSON.stringify(value), { "Content-Type": "application/json; charset=utf-8" });
}

/**
 * Answer a request that failed.
 * @param response The answer. When a part of it is sent already, it is cut off, so that nobody takes it for whole
 * @param err Why. Only an `AppError` is told: others could hold a path or a secret
 */
export function sendError(response: ServerResponse, err: unknown): void {
	if (response.headersSent) {
		response.destroy();
		return;
	}
	const error = err instanceof AppError ? err : new AppError("server-error", SERVER_ERROR_TEXT);
	endConnection(response);
	sendJson(response, error.getStatus(), error.getReply());
}

/**
 * Read a command's body. Its length and type must be checked already (`checkCommand`).
 * @param request The request
 * @return A promise that resolves to the JSON object in it. It rejects when it holds anything else, or is too long. The
 * connection ends then
 */
export async function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
	const pieces: Buffer[] = [];
	let size = 0;
	try {
		for await (const piece of request as AsyncIterable<Buffer>) {
			size += piece.length;
			// Defensive: the length that was checked is the most that Node reads.
			if (size > MAX_BODY_BYTES) throw new AppError("too-large", "The command is too large.");
			pieces.push(piece);
		}
	} catch (err) {
		if (err instanceof AppError) throw err;
		// Nobody is there to read this any more.
		throw new AppError("bad-request", "The request broke off.");
	}
	let value: unknown;
	try {
		value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(pieces)));
	} catch {
		throw new AppError("bad-request", "The request isn't valid JSON.");
	}
	if (!isRecord(value)) throw new AppError("bad-request", "The request must be a JSON object.");
	return value;
}

/**
 * Check that an object of a request has only fields we know. A misspelt one would otherwise do nothing, without a word.
 * @param value The object
 * @param names The fields it may have. It throws when there is another one
 * @param field Where the object is in the request, or "" for the request itself
 */
export function checkFields(value: Record<string, unknown>, names: readonly string[], field = ""): void {
	if (Object.keys(value).every((name) => names.includes(name))) return;
	const place = field ? ` in "${field}"` : "";
	throw new AppError("bad-request", `The request has a field${place} that doesn't exist.`, field || undefined);
}

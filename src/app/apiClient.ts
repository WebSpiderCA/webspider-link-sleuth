import type { AppErrorCode, AppErrorReply, SessionReply } from "../types/app";

import { toSingleLine } from "../lib/format";
import { isRecord } from "../lib/typeGuards";

/** Where the session's secret is kept. A reload of this tab finds it, another tab or website doesn't. */
const SECRET_NAME = "webspider-secret";
/** The longest wait for an ordinary answer. The server is on this computer, so more means that it hangs. */
const REPLY_TIMEOUT_MS = 30_000;

type SecretStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
/** What went wrong: the server's own code, or that nothing came that it could have sent. */
export type ApiErrorCode = AppErrorCode | "no-answer";

/**
 * ApiError is a request that the server refused, or didn't answer. Its message is written for people.
 */
export class ApiError extends Error {
	private code: ApiErrorCode;
	private field: string | null;

	/**
	 * Create the error.
	 * @param code What kind it is
	 * @param message What went wrong, on one line and without characters that turn the text around them
	 * @param field Which part of the request is wrong, or null
	 */
	public constructor(code: ApiErrorCode, message: string, field: string | null = null) {
		super(message);
		this.name = "ApiError";
		this.code = code;
		this.field = field;
	}

	/** Get what kind of error it is. */
	public getCode(): ApiErrorCode {
		return this.code;
	}

	/** Get which part of the request is wrong, such as "settings.depth", or null. */
	public getField(): string | null {
		return this.field;
	}
}

/**
 * ApiClient sends the page's requests to its server, with the session's secret.
 */
export class ApiClient {
	private storage: SecretStorage;
	/** The code from the start address, until it is used. */
	private startCode: string | null;

	/**
	 * Create the client.
	 * @param storage Keeps the secret: the tab's `sessionStorage`
	 * @param startCode The code that the app was opened with, or null after a reload
	 */
	public constructor(storage: SecretStorage, startCode: string | null) {
		this.storage = storage;
		this.startCode = startCode;
	}

	/**
	 * Get the secret for the start code, when there is one that wasn't used. Call it before anything else.
	 * @return A promise that resolves when requests can be made. It rejects with "no-session" when the page can't connect
	 */
	public async connect(): Promise<void> {
		if (this.startCode !== null) {
			const isKept = this.getSecret() !== null;
			try {
				const reply = await this.request<SessionReply>("/api/session", getCommand({ code: this.startCode }));
				this.storage.setItem(SECRET_NAME, reply.secret);
			} catch (err) {
				// The user went back to the start address in the history: the secret of then still works.
				if (!(err instanceof ApiError && err.getCode() === "bad-code" && isKept)) throw err;
			}
			this.startCode = null;
		}
		if (this.getSecret() === null) throw new ApiError("no-session", "This page isn't connected to the app.");
	}

	/**
	 * Read something.
	 * @param path Such as "/api/jobs"
	 * @return A promise that resolves to the reply. It rejects with an ApiError
	 */
	public async read<T>(path: string): Promise<T> {
		return this.request<T>(path, {});
	}

	/**
	 * Send a command.
	 * @param path Such as "/api/jobs"
	 * @param body What it says
	 * @param isPatient Whether to wait without a limit, for what the user does elsewhere
	 * @return A promise that resolves to the reply. It rejects with an ApiError
	 */
	public async send<T>(path: string, body: object = {}, isPatient = false): Promise<T> {
		return this.request<T>(path, getCommand(body), isPatient);
	}

	/**
	 * Open the stream of events.
	 * @param after The number of the last event that is known
	 * @param signal Ends the stream
	 * @return A promise that resolves to the stream. It rejects with an ApiError
	 */
	public async openStream(after: number, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
		const reply = await this.ask(`/api/events?after=${after}`, { signal });
		if (!reply.body) throw makeNoAnswerError();
		return reply.body;
	}

	/** Get the session's secret, or null. */
	private getSecret(): string | null {
		return this.storage.getItem(SECRET_NAME);
	}

	/** Make a request, and read the reply. */
	private async request<T>(path: string, options: RequestInit, isPatient = false): Promise<T> {
		const signal = isPatient ? null : AbortSignal.timeout(REPLY_TIMEOUT_MS);
		const reply = await this.ask(path, { ...options, signal });
		try {
			return (await reply.json()) as T;
		} catch (err) {
			throw makeNoAnswerError(err);
		}
	}

	/** Make a request, and check that it was accepted. */
	private async ask(path: string, options: RequestInit): Promise<Response> {
		const secret = this.getSecret();
		const headers = { ...options.headers, ...(secret === null ? {} : { Authorization: `Bearer ${secret}` }) };
		let reply: Response;
		try {
			reply = await fetch(path, { ...options, headers, cache: "no-store" });
		} catch (err) {
			throw makeNoAnswerError(err);
		}
		if (reply.ok) return reply;
		const error = await readError(reply);
		if (error.getCode() === "no-session") this.storage.removeItem(SECRET_NAME);
		throw error;
	}
}

/** Get what `fetch` needs for a command. */
function getCommand(body: object): RequestInit {
	return { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

/** Make the error for a server that isn't there. */
function makeNoAnswerError(cause?: unknown): ApiError {
	const error = new ApiError("no-answer", "The app doesn't answer. If you closed it, start it again.");
	error.cause = cause;
	return error;
}

/** Read why a request was refused. */
async function readError(reply: Response): Promise<ApiError> {
	let body: unknown = null;
	try {
		body = await reply.json();
	} catch {
		/* Something else than the app answered: said below. */
	}
	if (!isRecord(body) || !isRecord(body.error) || typeof body.error.message !== "string") return makeNoAnswerError();
	const { code, message, field } = (body as AppErrorReply).error;
	return new ApiError(code, toSingleLine(message), field ?? null);
}

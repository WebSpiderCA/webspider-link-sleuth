import type { Answer } from "../types/crawl";
import type { MirrorSkipped } from "../types/mirror";
import type { DownloadStore, StoredFile, StoreResult } from "./downloadStore";
import type { HttpAnswer } from "./httpClient";
import type { SiteClient } from "./siteClient";

import { findChallenge, judgeAnswer } from "./answerStatus";
import { isGzipType, isHtmlType } from "./contentTypes";
import { getUrlExtension } from "./url";

/** The statuses whose body is the file (RFC 9110, section 15.3). 206 is only when its range is the whole file. */
const WHOLE_STATUSES: ReadonlySet<number> = new Set([200, 203]);
const HTTP_PARTIAL = 206;
const HTTP_ERROR_MIN = 400;
/** Such as "bytes 0-999/1000". */
const CONTENT_RANGE_PATTERN = /^bytes 0-(\d+)\/(\d+)$/i;

/** The compressions that `HttpClient` undoes. */
const KNOWN_ENCODINGS: ReadonlySet<string> = new Set(["gzip", "x-gzip", "deflate", "br"]);
const NO_ENCODINGS: ReadonlySet<string> = new Set(["", "identity"]);
const GZIP_ENCODINGS: ReadonlySet<string> = new Set(["gzip", "x-gzip"]);
/** The extensions of archives that are gzip files themselves. */
const GZIP_EXTENSIONS: ReadonlySet<string> = new Set(["gz", "tgz"]);

/** Why a rule leaves a file out. */
export type Refusal = Omit<MirrorSkipped, "url">;

/** Where the redirects of an address may lead. */
export type RedirectRules = {
	/** Says why an address on the way isn't asked for, or null when it is. */
	checkStep: (url: URL) => Promise<Refusal | null>;
	/** Says why what the last address has isn't taken, or null when it is. Nothing of it has been downloaded yet. */
	checkEnd: (url: URL, isPage: boolean) => Refusal | null;
};

/** What came of the body: the file, why there is none, or that it is a page and wasn't downloaded. */
type BodyResult = StoreResult | { file: null; problem: "page" } | { file: null; problem: "refused"; refusal: Refusal };

/** What came of a download, with the site's last answer. */
export type Download = { answer: Answer } & (
	| { type: "saved"; file: StoredFile }
	/** It is a page, and the caller wanted to know that first. */
	| { type: "page" }
	| ({ type: "skipped" } & Refusal)
	| { type: "failed" | "blocked"; error: string }
);

type DownloadOptions = {
	/** Whether to leave a page alone, so that it can be opened instead. */
	isPageWanted?: boolean;
	/** Whether to ask once more when the connection breaks. It does, unless this is false. */
	isRetried?: boolean;
	/** Without them, it may lead anywhere. */
	redirectRules?: RedirectRules;
};

/**
 * FileDownloader gets files from the site with requests of its own, each whole or not at all. It never asks for a piece
 * of one, as Chrome does for video.
 */
export class FileDownloader {
	private client: SiteClient;
	private store: DownloadStore;

	/**
	 * Create the downloader for one mirror.
	 * @param client Makes the requests
	 * @param store Keeps the files
	 */
	public constructor(client: SiteClient, store: DownloadStore) {
		this.client = client;
		this.store = store;
	}

	/**
	 * Download a file.
	 * @param url Its address
	 * @param options How to ask
	 * @return A promise that resolves to what came of it. It rejects when the crawl is cancelled, the browser is gone, or
	 * the file can't be written
	 */
	public async download(url: URL, options: DownloadOptions = {}): Promise<Download> {
		const { isPageWanted = false, isRetried, redirectRules } = options;
		let current = url;
		const refusals: Refusal[] = [];
		const canFollow = async (target: URL): Promise<boolean> => {
			current = target;
			const refusal = await redirectRules?.checkStep(target);
			if (refusal) refusals.push(refusal);
			return !refusal;
		};
		const checkEnd = (isPage: boolean): Refusal | null =>
			current === url ? null : (redirectRules?.checkEnd(current, isPage) ?? null);
		const read = (answer: HttpAnswer): Promise<BodyResult | null> =>
			this.readAnswer(url, answer, isPageWanted, checkEnd);
		const { content, ...answer } = await this.client.request(url, { method: "GET", isRetried, read, canFollow });
		if (refusals.length > 0) return { answer, type: "skipped", ...refusals[0] };
		const { status, error } = judgeAnswer(answer);
		if (error !== null) return { answer, type: status === "blocked" ? "blocked" : "failed", error };
		if (!content) return { answer, type: "failed", error: `HTTP ${answer.status}, without a file` };
		if (content.file) return { answer, type: "saved", file: content.file };
		if (content.problem === "page") return { answer, type: "page" };
		if (content.problem === "refused") return { answer, type: "skipped", ...content.refusal };
		const { problem, detail } = content;
		return problem === "broken"
			? { answer, type: "failed", error: detail }
			: { answer, type: "skipped", reason: problem, detail };
	}

	/**
	 * Save the body of an answer.
	 * @param url The address that was asked for
	 * @param answer The answer
	 * @param isPageWanted Whether to leave a page alone
	 * @param checkEnd Says why it isn't taken from where the address led
	 * @return A promise that resolves to what came of it, or to null when the answer isn't a file. It rejects when the
	 * connection breaks: the file is then asked for once more
	 */
	private async readAnswer(
		url: URL,
		answer: HttpAnswer,
		isPageWanted: boolean,
		checkEnd: (isPage: boolean) => Refusal | null,
	): Promise<BodyResult | null> {
		const { status, headers } = answer;
		if (status >= HTTP_ERROR_MIN || findChallenge(headers) !== null) return null;
		const type = headers["content-type"] ?? "";
		const rangeSize = status === HTTP_PARTIAL ? getWholeRangeSize(headers["content-range"] ?? "") : null;
		if (status === HTTP_PARTIAL) {
			if (rangeSize === null) return makeBroken("The site sent only a piece of it");
		} else if (!WHOLE_STATUSES.has(status)) {
			return null;
		}
		if (isPageWanted && isHtmlType(type)) return { file: null, problem: "page" };
		const refusal = checkEnd(isHtmlType(type));
		if (refusal) return { file: null, problem: "refused", refusal };

		const encoding = getEncoding(headers);
		// The archive is what the link promises, not what is in it.
		const isArchive = GZIP_ENCODINGS.has(encoding) && (isGzipType(type) || GZIP_EXTENSIONS.has(getUrlExtension(url)));
		if (!isArchive && !NO_ENCODINGS.has(encoding) && !KNOWN_ENCODINGS.has(encoding)) {
			return makeBroken(`It is compressed in a way this tool can't undo (${encoding})`);
		}
		const isSentAsIs = isArchive || NO_ENCODINGS.has(encoding);
		return this.store.save(answer.openBody(isArchive), isSentAsIs ? (rangeSize ?? getLength(headers)) : null);
	}
}

/**
 * Get how long an answer says its body is, compressed as it is sent.
 * @param headers The answer's headers
 * @return The length in bytes, or null when it doesn't say
 */
export function getLength(headers: Readonly<Record<string, string>>): number | null {
	// An answer in chunks ends with its last chunk, whatever length it also gives (RFC 9112, section 6.3).
	if (headers["transfer-encoding"]) return null;
	const length = headers["content-length"] ?? "";
	return /^\d+$/.test(length) ? Number(length) : null;
}

/** Get the compression of an answer, in lower case. "" when it has none. */
export function getEncoding(headers: Readonly<Record<string, string>>): string {
	return (headers["content-encoding"] ?? "").trim().toLowerCase();
}

/** Get the size of the file a `Content-Range` header is about, or null when it isn't about all of it. */
function getWholeRangeSize(range: string): number | null {
	const [, last, length] = CONTENT_RANGE_PATTERN.exec(range) ?? [];
	return last !== undefined && Number(last) + 1 === Number(length) ? Number(length) : null;
}

/** Say that a body can't be saved whole. */
function makeBroken(detail: string): StoreResult {
	return { file: null, problem: "broken", detail };
}

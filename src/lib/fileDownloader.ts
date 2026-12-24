import type { Answer } from "../types/crawl";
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

/** What came of the body: the file, why there is none, or that it is a page and wasn't downloaded. */
type BodyResult = StoreResult | { file: null; problem: "page" };

/** What came of a download, with the site's last answer. */
export type Download = { answer: Answer } & (
	| { type: "saved"; file: StoredFile }
	/** It is a page, and the caller wanted to know that first. */
	| { type: "page" }
	| { type: "skipped"; reason: "max-size" | "max-total-size"; detail: string }
	| { type: "failed" | "blocked"; error: string }
);

type DownloadOptions = {
	/** Whether to leave a page alone, so that it can be opened instead. */
	isPageWanted?: boolean;
	/** Whether to ask once more when the connection breaks. It does, unless this is false. */
	isRetried?: boolean;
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
		const { isPageWanted = false, isRetried } = options;
		const read = (answer: HttpAnswer): Promise<BodyResult | null> => this.readAnswer(url, answer, isPageWanted);
		const { content, ...answer } = await this.client.request(url, { method: "GET", isRetried, read });
		const { status, error } = judgeAnswer(answer);
		if (error !== null) return { answer, type: status === "blocked" ? "blocked" : "failed", error };
		if (!content) return { answer, type: "failed", error: `HTTP ${answer.status}, without a file` };
		if (content.file) return { answer, type: "saved", file: content.file };
		if (content.problem === "page") return { answer, type: "page" };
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
	 * @return A promise that resolves to what came of it, or to null when the answer isn't a file. It rejects when the
	 * connection breaks: the file is then asked for once more
	 */
	private async readAnswer(url: URL, answer: HttpAnswer, isPageWanted: boolean): Promise<BodyResult | null> {
		const { status, headers } = answer;
		if (status >= HTTP_ERROR_MIN || findChallenge(headers) !== null) return null;
		const type = headers["content-type"] ?? "";
		if (status === HTTP_PARTIAL) {
			if (!isWholeRange(headers["content-range"] ?? "")) return makeBroken("The site sent only a piece of it");
		} else if (!WHOLE_STATUSES.has(status)) {
			return null;
		}
		if (isPageWanted && isHtmlType(type)) return { file: null, problem: "page" };

		const encoding = getEncoding(headers);
		// The archive is what the link promises, not what is in it.
		const isArchive = GZIP_ENCODINGS.has(encoding) && (isGzipType(type) || GZIP_EXTENSIONS.has(getUrlExtension(url)));
		if (!isArchive && !NO_ENCODINGS.has(encoding) && !KNOWN_ENCODINGS.has(encoding)) {
			return makeBroken(`It is compressed in a way this tool can't undo (${encoding})`);
		}
		const isSentAsIs = isArchive || NO_ENCODINGS.has(encoding);
		return this.store.save(answer.openBody(isArchive), isSentAsIs ? getLength(headers) : null);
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

/** Check whether a `Content-Range` header is about the whole file. */
function isWholeRange(range: string): boolean {
	const [, last, length] = CONTENT_RANGE_PATTERN.exec(range) ?? [];
	return last !== undefined && Number(last) + 1 === Number(length);
}

/** Say that a body can't be saved whole. */
function makeBroken(detail: string): StoreResult {
	return { file: null, problem: "broken", detail };
}

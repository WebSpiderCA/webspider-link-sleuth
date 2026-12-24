import type { RedirectHop } from "../types/browser";
import type { Frame, Page, Request } from "playwright-core";

import { waitWithTimeout } from "./cancel";
import { getMediaType } from "./contentTypes";
import { getEncoding, getLength } from "./fileDownloader";
import { getUrlKey, parseHttpUrl } from "./url";

/** The kinds of requests, as Playwright names them, that are for files a page uses. Not its data: `fetch` and `xhr`. */
const FILE_TYPES: ReadonlySet<string> = new Set([
	"stylesheet",
	"script",
	"image",
	"font",
	"media",
	"manifest",
	"texttrack",
	"other",
]);
/** Those whose bytes Chrome gives as the site sent them, if it has all of them. It asks for video in pieces. */
const COPIED_TYPES: ReadonlySet<string> = new Set(["image", "font"]);
/** Types that Chrome decodes as text, so that the bytes aren't the site's. */
const TEXT_TYPE_PATTERN = /^text\/|[/+](?:xml|json)$/;
/** The largest copy to take from Chrome, which gives it whole. Larger files go to the disk as they come. */
const MAX_COPY_BYTES = 5 * 1024 * 1024;
const HTTP_OK = 200;

/** A file a page loaded. */
export type LoadedFile = {
	/** The address the page asked for, before any redirect. */
	url: URL;
	isCss: boolean;
	/** The last request for it. */
	request: Request;
};

/** Chrome's own copy of a file. */
export type BrowserCopy = {
	bytes: Uint8Array;
	/** The `Content-Type` header. */
	contentType: string;
	status: number;
	/** The key of the address that answered. */
	finalUrl: string;
	redirects: RedirectHop[];
};

/**
 * PageRequests keeps what a page asks for by itself, so that files that only a script knows of are found too.
 */
export class PageRequests {
	private page: Page;
	private requests: Request[];
	private finished: Set<Request>;

	/**
	 * Start listening to a page.
	 * @param page A page that hasn't opened anything yet
	 */
	public constructor(page: Page) {
		this.page = page;
		this.requests = [];
		this.finished = new Set<Request>();
		page.on("request", (request) => {
			if (FILE_TYPES.has(request.resourceType()) && request.method() === "GET") this.requests.push(request);
		});
		page.on("requestfinished", (request) => this.finished.add(request));
	}

	/**
	 * Get the files the page loaded, or tried to. Those of frames with an address of their own are left out: they are
	 * found when that page is opened, if it is one of the mirror's.
	 * @return The files, each once
	 */
	public getFiles(): LoadedFile[] {
		const files = new Map<string, LoadedFile>();
		for (const request of this.requests) {
			// Only the last request of a chain of redirects has the file.
			if (request.redirectedTo() || !this.isOfPage(request)) continue;
			const url = parseHttpUrl(getChain(request)[0].url());
			if (url) files.set(getUrlKey(url), { url, isCss: request.resourceType() === "stylesheet", request });
		}
		return [...files.values()];
	}

	/**
	 * Get Chrome's copy of a file, if it is surely whole and just as the site sent it. The page must still be open.
	 * @param file One of `getFiles`
	 * @param timeoutMs The longest wait for Chrome, in milliseconds
	 * @param signal Cancels the crawl
	 * @return A promise that resolves to the copy, or to null when the file must be downloaded. It rejects only when the
	 * crawl is cancelled
	 */
	public async getCopy({ request }: LoadedFile, timeoutMs: number, signal?: AbortSignal): Promise<BrowserCopy | null> {
		const response = request.existingResponse();
		if (!response || !this.finished.has(request) || !COPIED_TYPES.has(request.resourceType())) return null;
		const headers = response.headers();
		const length = getLength(headers);
		if (response.status() !== HTTP_OK || response.fromServiceWorker() || getEncoding(headers)) return null;
		if (length === null || length > MAX_COPY_BYTES) return null;
		const contentType = headers["content-type"] ?? "";
		if (TEXT_TYPE_PATTERN.test(getMediaType(contentType))) return null;
		let bytes: Uint8Array;
		try {
			bytes = await waitWithTimeout(response.body(), timeoutMs, "Chrome didn't give its copy.", signal);
		} catch {
			signal?.throwIfAborted();
			// Chrome doesn't keep every file for long. It is then downloaded.
			return null;
		}
		if (bytes.length !== length) return null;
		const redirects = getChain(request)
			.slice(0, -1)
			.map((step) => ({ url: toKey(step.url()), status: step.existingResponse()?.status() ?? 0 }));
		return { bytes, contentType, status: HTTP_OK, finalUrl: toKey(response.url()), redirects };
	}

	/** Check whether a request is the page's own, or that of a frame that is a part of it. */
	private isOfPage(request: Request): boolean {
		let frame: Frame;
		try {
			frame = request.frame();
		} catch {
			// A service worker's request has no frame.
			return false;
		}
		return frame === this.page.mainFrame() || parseHttpUrl(frame.url()) === null;
	}
}

/** Get the requests that led to one by redirects, the first one first, and itself. */
function getChain(request: Request): Request[] {
	const chain = [request];
	for (let step = request.redirectedFrom(); step; step = step.redirectedFrom()) chain.unshift(step);
	return chain;
}

/** Get the key of a web address, as text. */
function toKey(address: string): string {
	return getUrlKey(new URL(address));
}

import type { Frame, Page, Request } from "playwright-core";

import { EventEmitter } from "node:events";

import { beforeEach, describe, expect, it } from "vitest";

import { PageRequests } from "./pageRequests";

const SITE = "https://site.test";
const BYTES = Buffer.from([1, 2, 3, 0xff]);
const MAIN_FRAME = { url: () => `${SITE}/` } as Frame;

let page: EventEmitter;
let requests: PageRequests;

beforeEach(() => {
	page = Object.assign(new EventEmitter(), { mainFrame: () => MAIN_FRAME });
	requests = new PageRequests(page as unknown as Page);
});

type Changes = {
	type?: string;
	method?: string;
	frameUrl?: string;
	status?: number;
	headers?: Record<string, string>;
	body?: () => Promise<Buffer>;
	from?: Request;
	isFinished?: boolean;
	isWorker?: boolean;
};

/** Let the page ask for something: a picture that came whole, unless the changes say otherwise. */
function ask(path: string, changes: Changes = {}): Request {
	const { type = "image", method = "GET", frameUrl, status = 200, from, isFinished = true } = changes;
	const headers = { "content-type": "image/png", "content-length": String(BYTES.length), ...changes.headers };
	let next: Request | null = null;
	const response = {
		url: () => SITE + path,
		status: () => status,
		headers: () => headers,
		fromServiceWorker: () => changes.isWorker ?? false,
		body: changes.body ?? (async () => BYTES),
	};
	const request = {
		url: () => SITE + path,
		resourceType: () => type,
		method: () => method,
		frame: () => (frameUrl === undefined ? MAIN_FRAME : { url: () => frameUrl }),
		redirectedFrom: () => from ?? null,
		redirectedTo: () => next,
		existingResponse: () => (isFinished ? response : null),
		setNext: (other: Request) => (next = other),
	} as unknown as Request;
	(from as unknown as { setNext: (other: Request) => void } | undefined)?.setNext(request);
	page.emit("request", request);
	if (isFinished) page.emit("requestfinished", request);
	return request;
}

/** Get Chrome's copy of the only file, as text, or null. */
async function getOnlyCopy(): Promise<unknown> {
	const [file, ...others] = requests.getFiles();
	expect(others).toEqual([]);
	return requests.getCopy(file, 50);
}

describe("PageRequests.getFiles", () => {
	it("gives the files the page uses, each once, but not its data", () => {
		for (const path of ["/a.png", "/a.png#x", "/b.png"]) ask(path);
		ask("/main.css", { type: "stylesheet" });
		ask("/later.mp4", { type: "media", isFinished: false });
		ask("/api", { type: "fetch" });
		ask("/", { type: "document" });
		ask("/log", { type: "other", method: "POST" });
		expect(requests.getFiles().map(({ url, isCss }) => `${url.pathname} ${isCss}`)).toEqual([
			"/a.png false",
			"/b.png false",
			"/main.css true",
			"/later.mp4 false",
		]);
	});

	it("leaves out those of frames that are pages of their own", () => {
		ask("/advert.png", { frameUrl: "https://ads.test/" });
		ask("/inner.png", { frameUrl: "about:srcdoc" });
		expect(requests.getFiles().map(({ url }) => url.pathname)).toEqual(["/inner.png"]);
	});

	it("gives a redirected file once, by the address the page asked for", async () => {
		const first = ask("/old.png", { status: 301 });
		ask("/new.png", { from: first });
		expect(requests.getFiles().map(({ url }) => url.pathname)).toEqual(["/old.png"]);
		expect(await getOnlyCopy()).toMatchObject({
			finalUrl: `${SITE}/new.png`,
			redirects: [{ url: `${SITE}/old.png`, status: 301 }],
		});
	});
});

describe("PageRequests.getCopy", () => {
	it("gives a picture that came whole", async () => {
		ask("/a.png");
		expect(await getOnlyCopy()).toEqual({
			bytes: BYTES,
			contentType: "image/png",
			status: 200,
			finalUrl: `${SITE}/a.png`,
			redirects: [],
		});
	});

	it.each<[string, Changes]>([
		["is a piece", { status: 206 }],
		["is a video", { type: "media" }],
		["is a script, which Chrome decodes", { type: "script", headers: { "content-type": "text/javascript" } }],
		["is a drawing, which Chrome decodes", { headers: { "content-type": "image/svg+xml" } }],
		["is compressed", { headers: { "content-encoding": "gzip" } }],
		["has no length", { headers: { "content-length": "" } }],
		["has another length", { headers: { "content-length": "5" } }],
		["is large", { headers: { "content-length": String(10 ** 7) } }],
		["hasn't come yet", { isFinished: false }],
		["comes from a service worker", { isWorker: true }],
		["is gone from Chrome's memory", { body: () => Promise.reject(new Error("evicted")) }],
		["never comes out of Chrome", { body: () => new Promise(() => {}) }],
	])("gives nothing when it %s", async (_name, changes) => {
		ask("/a", changes);
		expect(await getOnlyCopy()).toBeNull();
	});
});

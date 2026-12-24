import type { ExtractedPage, PageLoad } from "../types/browser";
import type { Page } from "playwright-core";

import { describe, expect, it, vi } from "vitest";

import { extractPage } from "./pageExtractor";
import { readPage } from "./pageReading";

vi.mock("./pageExtractor", () => ({ extractPage: vi.fn() }));

const PAGE = "https://site.test/a";
const NEXT = "https://site.test/next";
const extract = vi.mocked(extractPage);

/** Read a page that shows this content, and may have moved on or been cut off. */
function read(
	content: Partial<ExtractedPage> | Error,
	{ isShown = true, isCutOff = false, signal }: { isShown?: boolean; isCutOff?: boolean; signal?: AbortSignal } = {},
): ReturnType<typeof readPage> {
	if (content instanceof Error) extract.mockRejectedValue(content);
	else extract.mockResolvedValue({ url: PAGE, unreadableFrames: [], ...content } as ExtractedPage);
	const page = { url: () => (isShown ? PAGE : NEXT) } as unknown as Page;
	const load = { finalUrl: PAGE, isCutOff, isShown: () => isShown } as unknown as PageLoad;
	return readPage(page, load, { timeoutMs: 1000, isOwnUrl: (url) => url.hostname === "site.test", signal });
}

describe("readPage", () => {
	it("gives the content of a page that was read whole", async () => {
		expect(await read({ title: "A" })).toMatchObject({
			content: { title: "A" },
			isWhole: true,
			crawl: "done",
			crawlError: null,
			nextUrl: null,
		});
	});

	it("says why a page couldn't be read, instead of finding no links", async () => {
		expect(await read(new Error("too busy"))).toMatchObject({
			content: null,
			isWhole: false,
			crawl: "failed",
			crawlError: "too busy",
		});
	});

	it("never files the next page's links under this one", async () => {
		expect(await read({ url: `${NEXT}#x` }, { isShown: false })).toMatchObject({
			content: null,
			crawl: "failed",
			crawlError: "The page sent the browser on while it was read",
			nextUrl: new URL(NEXT),
		});
		expect(await read(new Error("destroyed"), { isShown: false })).toMatchObject({ content: null, crawl: "failed" });
	});

	it("keeps what was read just before the page moved on, but as a part", async () => {
		expect(await read({ url: `${PAGE}#x` }, { isShown: false })).toMatchObject({
			content: { url: `${PAGE}#x` },
			isWhole: false,
			crawl: "partial",
			nextUrl: new URL(NEXT),
		});
	});

	it("reads a page that only shows another address", async () => {
		expect(await read({ url: "https://site.test/app/home" })).toMatchObject({ isWhole: true, crawl: "done" });
	});

	it("says that the end of a page is missing", async () => {
		const reading = await read({}, { isCutOff: true });

		expect(reading).toMatchObject({ isWhole: false, crawl: "partial" });
		expect(reading.crawlError).toContain("shows only its first part");
	});

	it("misses the site's own frames only", async () => {
		const error = "too busy";
		const others = ["https://adverts.test/", "chrome-error://chromewebdata/", ""].map((url) => ({ url, error }));

		expect(await read({ unreadableFrames: others })).toMatchObject({ crawl: "done", crawlError: null });
		expect(await read({ unreadableFrames: [...others, { url: `${PAGE}/frame`, error }] })).toMatchObject({
			isWhole: true,
			crawl: "partial",
			crawlError: `Frame ${PAGE}/frame: too busy`,
		});
	});

	it("rejects when the crawl is cancelled", async () => {
		const signal = AbortSignal.abort(new Error("stopped"));

		await expect(read(new Error("closed"), { signal })).rejects.toThrow("stopped");
	});
});

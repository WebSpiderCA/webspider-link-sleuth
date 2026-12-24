import type { ExtractedPage, PageLoad } from "../types/browser";
import type { Page } from "playwright-core";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { capturePage } from "./pageCapture";
import { extractPage } from "./pageExtractor";

vi.mock("./pageExtractor", () => ({ extractPage: vi.fn() }));

// The same with real pages is tested in test/e2e/mirror.test.ts.

const URL_A = "https://site.test/a";
const extract = vi.mocked(extractPage);

beforeEach(() => {
	extract.mockReset();
	extract.mockResolvedValue({ url: URL_A, title: "A" } as ExtractedPage);
});

/** Make a page that shows one thing. */
function makePage(changes: Partial<Record<"content" | "evaluate" | "url", unknown>> = {}): Page {
	return {
		content: async () => "<p>A</p>",
		evaluate: async () => ({
			page: "windows-1251",
			scripts: [
				[`${URL_A}.js#x`, "koi8-r"],
				["data:,", "x"],
			],
		}),
		url: () => "https://site.test/next",
		...changes,
	} as unknown as Page;
}

/** Make what loading the page gave. */
function makeLoad(isShown = true, isCutOff = false): PageLoad {
	return { finalUrl: URL_A, isCutOff, isShown: () => isShown } as PageLoad;
}

describe("capturePage", () => {
	it("takes the HTML, what it holds, and the character sets of its files", async () => {
		expect(await capturePage(makePage(), makeLoad(), { timeoutMs: 100 })).toEqual({
			html: "<p>A</p>",
			problem: null,
			content: { url: URL_A, title: "A" },
			charsets: { page: "windows-1251", scripts: new Map([[`${URL_A}.js`, "koi8-r"]]) },
			nextUrl: null,
		});
	});

	it("gives no HTML of a page that was cut off, but what it holds", async () => {
		const capture = await capturePage(makePage(), makeLoad(true, true), { timeoutMs: 100 });
		expect(capture).toMatchObject({
			html: null,
			problem: expect.stringContaining("download"),
			content: { title: "A" },
		});
	});

	it("doesn't take the next page for this one", async () => {
		const options = { timeoutMs: 100 };
		const own = await capturePage(makePage(), makeLoad(false), options);
		expect(own).toMatchObject({ html: null, content: { title: "A" }, nextUrl: new URL("https://site.test/next") });
		extract.mockResolvedValue({ url: "https://site.test/next", title: "Next" } as ExtractedPage);
		expect(await capturePage(makePage(), makeLoad(false), options)).toMatchObject({ html: null, content: null });
	});

	it("says why a page can't be read, and doesn't wait for ever", async () => {
		const page = makePage({ content: () => new Promise(() => {}) });
		const busy = await capturePage(page, makeLoad(), { timeoutMs: 20 });
		expect(busy).toMatchObject({ html: null, problem: "it is too busy to be read", content: { title: "A" } });
		extract.mockRejectedValue(new Error("broken"));
		expect(await capturePage(makePage(), makeLoad(), { timeoutMs: 20 })).toMatchObject({
			html: null,
			problem: "broken",
		});
	});

	it("rejects when the crawl is cancelled", async () => {
		const signal = AbortSignal.abort(new Error("enough"));
		await expect(capturePage(makePage(), makeLoad(), { timeoutMs: 20, signal })).rejects.toThrow("enough");
	});
});

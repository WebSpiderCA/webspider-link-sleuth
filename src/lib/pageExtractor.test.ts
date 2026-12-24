import type { Page } from "playwright-core";

import { describe, expect, it } from "vitest";

import { extractPage } from "./pageExtractor";

// What the function in the page finds is tested in a real Chrome: test/e2e/pageExtractor.test.ts.

const OPTIONS = { timeoutMs: 1000 };
const EMPTY = {
	title: "",
	url: "http://a.test/",
	base: "http://a.test/",
	attributes: [],
	styles: [],
	ids: [],
	robots: [],
	canonical: null,
};

type FakeFrame = { url: () => string; evaluate: () => Promise<unknown>; isDetached: () => boolean };

/** Make a stand-in frame that gives a result, or fails. */
function makeFrame(result: unknown, url = "http://a.test/", isDetached = false): FakeFrame {
	return {
		url: () => url,
		evaluate: async () => {
			if (result instanceof Error) throw result;
			return result;
		},
		isDetached: () => isDetached,
	};
}

/** Make a stand-in page with a main frame and others. */
function makePage(...frames: FakeFrame[]): Page {
	return { mainFrame: () => frames[0], frames: () => frames } as unknown as Page;
}

/** Make an attribute as the page gives it. */
function makeAttribute(tag: string, value: string, rel = ""): Record<string, string> {
	return { tag, value, rel, text: "" };
}

describe("extractPage", () => {
	it("fails when the page can't be read, instead of finding no links", async () => {
		const page = makePage(makeFrame(new Error("__name is not defined")));

		await expect(extractPage(page, OPTIONS)).rejects.toThrow("__name is not defined");
	});

	it("fails when the page gives back something else", async () => {
		await expect(extractPage(makePage(makeFrame(undefined)), OPTIONS)).rejects.toThrow("couldn't be read");
		await expect(extractPage(makePage(makeFrame({})), OPTIONS)).rejects.toThrow("couldn't be read");
	});

	it("fails when the page doesn't answer in time", async () => {
		const busyFrame = { ...makeFrame(EMPTY), evaluate: () => new Promise(() => {}) };

		await expect(extractPage(makePage(busyFrame), { timeoutMs: 5 })).rejects.toThrow("too busy");
	});

	it("ends at once with the reason when cancelled", async () => {
		const busyFrame = { ...makeFrame(EMPTY), evaluate: () => new Promise(() => {}) };
		const signal = AbortSignal.abort(new Error("stopped"));

		await expect(extractPage(makePage(makeFrame(EMPTY), busyFrame), { ...OPTIONS, signal })).rejects.toThrow("stopped");
	});

	it("names the frames it can't read, and keeps the rest", async () => {
		const content = await extractPage(
			makePage(
				makeFrame({ ...EMPTY, attributes: [makeAttribute("a", "/one")] }),
				makeFrame(new Error("frame.evaluate: Target crashed"), "http://b.test/"),
				// It has moved on since it was read.
				makeFrame({ ...EMPTY, url: "http://c.test/", attributes: [makeAttribute("a", "/two")] }, "http://d.test/"),
			),
			OPTIONS,
		);

		expect(content.links.map((link) => [link.raw, link.frameUrl])).toEqual([
			["/one", "http://a.test/"],
			["/two", "http://c.test/"],
		]);
		expect(content.unreadableFrames).toEqual([{ url: "http://b.test/", error: "Target crashed" }]);
	});

	it("forgets a frame the page has removed meanwhile", async () => {
		const removed = makeFrame(new Error("Frame was detached"), "http://b.test/", true);

		expect((await extractPage(makePage(makeFrame(EMPTY), removed), OPTIONS)).unreadableFrames).toEqual([]);
	});

	it.each([
		["a", "", "link"],
		["area", "", "link"],
		["meta-refresh", "", "link"],
		["iframe", "", "frame"],
		["img", "", "asset"],
		["video:poster", "", "asset"],
		["link", "stylesheet", "asset"],
		["link", "shortcut icon", "asset"],
		["link", "apple-touch-icon", "asset"],
		["link", "apple-touch-icon-precomposed", "asset"],
		["link", "apple-touch-startup-image", "asset"],
		["link", "mask-icon", "asset"],
		["link:imagesrcset", "preload", "asset"],
		["link", "next", "link"],
		["link", "", "link"],
	])("takes the address of %j with rel %j as a %s", async (tag, rel, kind) => {
		const attribute = makeAttribute(tag, tag === "meta-refresh" ? "0;url=/a" : "/a", rel);
		const { links } = await extractPage(makePage(makeFrame({ ...EMPTY, attributes: [attribute] })), OPTIONS);

		expect(links).toMatchObject([{ raw: "/a", kind, tag, rel }]);
	});

	it("leaves out what isn't worth checking", async () => {
		const attributes = [
			makeAttribute("link", "/a", "canonical"),
			makeAttribute("link", "//cdn.test", "dns-prefetch preconnect"),
			makeAttribute("a", "  "),
			makeAttribute("use", "#icon"),
			makeAttribute("meta-refresh", "30"),
		];
		const { links } = await extractPage(makePage(makeFrame({ ...EMPTY, attributes })), OPTIONS);

		expect(links).toEqual([]);
	});

	it("keeps a link to a part of the same page", async () => {
		const frame = makeFrame({ ...EMPTY, attributes: [makeAttribute("a", " #top ")] });

		expect((await extractPage(makePage(frame), OPTIONS)).links[0].raw).toBe("#top");
	});
});

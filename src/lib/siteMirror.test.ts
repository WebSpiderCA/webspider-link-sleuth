import type { ExtractedPage, PageLink, PageLoad } from "../types/browser";
import type { RobotsDecision } from "../types/robots";
import type { MirrorOptions } from "../types/mirror";
import type { CrawlSession } from "./crawlSession";
import type { HttpAnswer } from "./httpClient";
import type { PageCapture } from "./pageCapture";
import type { MirrorFindings } from "./siteMirror";
import type { Page } from "playwright-core";

import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeMirrorOptions } from "../../test/fixtures/mirrorOptions";
import { CrawlReporter } from "./crawlProgress";
import { parseCrawlScope } from "./crawlScope";
import { DownloadStore } from "./downloadStore";
import { capturePage } from "./pageCapture";
import { SiteMirror } from "./siteMirror";

vi.mock("./pageCapture", () => ({ capturePage: vi.fn() }));

// The same with a real browser is tested in test/e2e/mirror.test.ts.

const START = "https://site.test/";
const LOGGER = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };

/** What the stand-in site has at an address: a page with links, a file, or a way to elsewhere. */
type Answer = {
	links?: [href: string, kind: PageLink["kind"]][];
	type?: string;
	status?: number;
	to?: string;
	/** Chrome doesn't open it. */
	error?: string;
	isLost?: boolean;
	capture?: Partial<PageCapture>;
};

let site: Record<string, Answer>;
/** The addresses that robots.txt doesn't allow. */
let refused: string[];
let folder: string;
let opened: string[];
let requested: string[];

beforeEach(async () => {
	vi.clearAllMocks();
	[site, refused, opened, requested] = [{}, [], [], []];
	folder = await mkdtemp(join(tmpdir(), "webspider-site-"));
	vi.mocked(capturePage).mockImplementation(async (_page, load) => {
		const { links = [], capture } = site[load.finalUrl];
		const content = {
			url: load.finalUrl,
			title: load.finalUrl,
			links: links.map(([raw, kind]) => {
				const place = { base: load.finalUrl, frameUrl: load.finalUrl };
				return { raw, kind, tag: "a", text: "", rel: "", ...place };
			}),
			styles: [],
		} as unknown as ExtractedPage;
		return { html: "<p>", problem: null, content, charsets: null, nextUrl: null, ...capture };
	});
});

afterEach(async () => {
	await rm(folder, { recursive: true, force: true });
});

/** Follow an address to where it leads. */
function follow(url: URL): { finalUrl: string; answer: Answer; redirects: { url: string; status: number }[] } {
	const redirects: { url: string; status: number }[] = [];
	let finalUrl = url.href;
	for (let to = site[finalUrl]?.to; to; to = site[finalUrl]?.to) {
		redirects.push({ url: finalUrl, status: 301 });
		finalUrl = to;
	}
	return { finalUrl, answer: site[finalUrl] ?? { status: 404 }, redirects };
}

/** Make a crawl's session with the stand-in site. */
function makeSession(): CrawlSession {
	const visit = async (
		url: URL,
		read: (page: Page, load: PageLoad) => Promise<unknown>,
		onOpen: (page: Page) => void,
	): Promise<unknown> => {
		opened.push(url.href);
		const { finalUrl, answer, redirects } = follow(url);
		if (answer.error) return { load: null, error: answer.error, isLost: answer.isLost ?? false, durationMs: 1 };
		const page = new EventEmitter() as unknown as Page;
		onOpen(page);
		const { type = "text/html", status = 200 } = answer;
		const headers = { "content-type": type };
		const isHtml = type === "text/html";
		const load = { finalUrl, status, headers, contentType: type, redirects, isHtml } as Partial<PageLoad> as PageLoad;
		return { load, content: await read(page, load), durationMs: 1 };
	};
	const request = async (url: URL, { read }: { read: (answer: HttpAnswer) => Promise<unknown> }): Promise<unknown> => {
		requested.push(url.href);
		const { finalUrl, answer, redirects } = follow(url);
		const { type = "text/html", status = 200 } = answer;
		const headers = { "content-type": type };
		const content = await read({ status, headers, openBody: () => Readable.from([Buffer.from("body")]) });
		return { finalUrl, status, headers, contentType: type, redirects, error: null, durationMs: 1, content };
	};
	const checkRobots = async (url: URL, isStart: boolean): Promise<RobotsDecision> =>
		isStart || !refused.includes(url.href) ? { isAllowed: true } : { isAllowed: false, reason: "rule" };
	return {
		signal: new AbortController().signal,
		visitor: { visit, checkRobots },
		client: { request },
		isBrowserRunning: () => true,
		stop: vi.fn(),
	} as unknown as CrawlSession;
}

/** Mirror the stand-in site. */
async function run(changes: Partial<MirrorOptions> = {}): Promise<MirrorFindings> {
	const options = makeMirrorOptions(START, folder, changes);
	const store = new DownloadStore(folder, options);
	const tools = { scope: parseCrawlScope(options), store, reporter: new CrawlReporter(LOGGER), logger: LOGGER };
	return new SiteMirror({ ...tools, session: makeSession() }, options).runCrawl();
}

/** Get what was saved: each address, and whether Chrome's page or the site's file. */
function getSaved({ saved }: MirrorFindings): string[] {
	return saved.map(({ item, content }) => `${item.url} ${content.form}`).sort();
}

describe("SiteMirror", () => {
	it("goes on with www. when the start address leads there", async () => {
		site[START] = { to: "https://www.site.test/" };
		site["https://www.site.test/"] = { links: [["/a", "link"]] };
		site["https://www.site.test/a"] = {};
		const findings = await run({ noParent: true });
		expect(getSaved(findings)).toEqual(["https://www.site.test/ shown", "https://www.site.test/a shown"]);
		expect([...findings.redirects]).toEqual([[START, "https://www.site.test/"]]);
	});

	it("warns when it saves a page that Chrome couldn't read, since what that leads to is missing", async () => {
		site[START] = {
			links: [
				["/busy", "link"],
				["/lost", "link"],
			],
		};
		site[`${START}busy`] = { capture: { html: null, problem: "It is too busy.", content: null } };
		site[`${START}lost`] = { error: "It went nowhere.", isLost: true };
		await run();
		expect(LOGGER.warn.mock.calls).toEqual([
			[expect.stringMatching(/couldn't read .*\/busy: It is too busy\. .*missing/)],
		]);
	});

	it("warns when a page doesn't open in Chrome, and is saved as the site sent it", async () => {
		site[START] = { error: "Timeout 1000ms exceeded." };
		expect(getSaved(await run())).toEqual([`${START} sent`]);
		expect(LOGGER.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Timeout 1000ms exceeded. The files"));
	});

	it("saves nothing of another site that the start address leads to, and warns", async () => {
		site[START] = { to: "https://other.test/" };
		site["https://other.test/"] = { links: [["/a", "link"]] };
		const findings = await run();
		expect(findings).toMatchObject({ saved: [], skipped: [{ url: START, reason: "external" }], stopReason: null });
		expect(LOGGER.warn).toHaveBeenCalledTimes(1);
	});

	it("saves a page once that several addresses lead to", async () => {
		site[START] = { links: ["/1", "/2", "/page"].map((path) => [path, "link"]) };
		site[`${START}1`] = { to: `${START}page` };
		site[`${START}2`] = { to: `${START}page` };
		site[`${START}page`] = {};
		const findings = await run();
		expect(getSaved(findings)).toEqual([`${START} shown`, `${START}page shown`]);
		expect(findings.redirects.size).toBe(2);
		expect(capturePage).toHaveBeenCalledTimes(2);
	});

	it("asks robots.txt and the rules about where a page leads", async () => {
		site[START] = { links: ["/1", "/2"].map((path) => [path, "link"]) };
		site[`${START}1`] = { to: `${START}private` };
		site[`${START}2`] = { to: "https://other.test/" };
		site[`${START}private`] = {};
		site["https://other.test/"] = {};
		refused = [`${START}private`];
		const findings = await run();
		expect(getSaved(findings)).toEqual([`${START} shown`]);
		expect(findings.skipped).toMatchObject([
			{ url: `${START}1`, reason: "robots.txt" },
			{ url: `${START}2`, reason: "external", detail: "It leads to https://other.test/" },
			{ url: `${START}private`, reason: "robots.txt" },
		]);
	});

	it("saves what a page uses although robots.txt doesn't let its links be followed", async () => {
		site[START] = {
			links: [
				["/a.pdf", "link"],
				["/chart", "link"],
				["/next", "link"],
			],
		};
		site[`${START}next`] = {
			links: [
				["/a.pdf", "asset"],
				["/chart", "asset"],
			],
		};
		site[`${START}a.pdf`] = { type: "application/pdf" };
		site[`${START}chart`] = { type: "image/png" };
		refused = [`${START}a.pdf`, `${START}chart`];
		const findings = await run();
		expect(getSaved(findings)).toEqual([
			`${START} shown`,
			`${START}a.pdf sent`,
			`${START}chart sent`,
			`${START}next shown`,
		]);
		expect(opened).toEqual([START, `${START}next`]);
	});

	it("opens a page that looked like a file, and downloads a file that looked like a page", async () => {
		site[START] = {
			links: [
				["/Node.js", "link"],
				["/download", "link"],
			],
		};
		site[`${START}Node.js`] = { links: [["/deeper", "link"]] };
		site[`${START}download`] = { type: "application/zip" };
		site[`${START}deeper`] = {};
		const findings = await run({ depth: 2 });
		expect(getSaved(findings)).toEqual([
			`${START} shown`,
			`${START}Node.js shown`,
			`${START}deeper shown`,
			`${START}download sent`,
		]);
		expect(requested).toEqual([`${START}Node.js`, `${START}download`]);
	});

	it("takes the site's own page when Chrome's isn't whole or didn't open, but not one that leads nowhere", async () => {
		site[START] = { links: ["/cut", "/lost"].map((path) => [path, "link"]) };
		site[`${START}cut`] = {
			links: [["/a.png", "asset"]],
			capture: { html: null, problem: "cut off", nextUrl: new URL("/next", START) },
		};
		site[`${START}a.png`] = { type: "image/png" };
		site[`${START}next`] = { error: "timeout" };
		site[`${START}lost`] = { error: "sent on to nowhere", isLost: true };
		const findings = await run();
		expect(getSaved(findings)).toEqual([
			`${START} shown`,
			`${START}a.png sent`,
			`${START}cut sent`,
			`${START}next sent`,
		]);
		const notes = findings.saved.flatMap(({ content }) => content.note ?? []);
		expect(notes.map((note) => note.split(": ")[1]).sort()).toEqual(["cut off", "timeout"]);
		expect(findings.errors).toMatchObject([{ url: `${START}lost`, error: "sent on to nowhere" }]);
	});

	it("tells a site that turns it away from a broken one, and asks no second time", async () => {
		site[START] = { links: ["/closed", "/gone"].map((path) => [path, "link"]) };
		site[`${START}closed`] = { status: 403 };
		const findings = await run();
		expect(findings.errors.map(({ url, result }) => `${url} ${result}`)).toEqual([
			`${START}closed blocked`,
			`${START}gone failed`,
		]);
		expect(requested).toEqual([]);
	});

	it("goes on after a mistake of its own with one page", async () => {
		site[START] = { links: ["/a", "/b"].map((path) => [path, "link"]) };
		site[`${START}a`] = {};
		site[`${START}b`] = {};
		const capture = vi.mocked(capturePage).getMockImplementation()!;
		vi.mocked(capturePage).mockImplementation(async (page, load, options) => {
			if (load.finalUrl.endsWith("/a")) throw new Error("oops");
			return capture(page, load, options);
		});
		const findings = await run();
		expect(getSaved(findings)).toEqual([`${START} shown`, `${START}b shown`]);
		expect(findings).toMatchObject({ errors: [{ url: `${START}a`, error: "oops" }], stopReason: null });
	});
});

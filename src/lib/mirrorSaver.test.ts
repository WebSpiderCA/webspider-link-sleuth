import type { PageLoad } from "../types/browser";
import type { Download, FileDownloader } from "./fileDownloader";
import type { MirrorItem } from "./mirrorPlan";

import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CrawlReporter } from "./crawlProgress";
import { parseCrawlScope } from "./crawlScope";
import { DownloadStore } from "./downloadStore";
import { MirrorPlan } from "./mirrorPlan";
import { MirrorRules } from "./mirrorRules";
import { MirrorSaver } from "./mirrorSaver";

const START = "https://site.test/";
const LOGGER = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
const LOAD = { status: 200, contentType: "text/html" } as PageLoad;

let folder: string;
let store: DownloadStore;
let plan: MirrorPlan;
let saver: MirrorSaver;
let download: Download;
let styleSheets: string[];

beforeEach(async () => {
	folder = await mkdtemp(join(tmpdir(), "webspider-saver-"));
	store = new DownloadStore(folder, { maxFileBytes: 100, maxTotalBytes: 1000 });
	const scope = parseCrawlScope({ startUrls: [START], include: [], exclude: [], sameDomain: false });
	const rules = new MirrorRules(scope, { noParent: false, spanHosts: false, accept: [], reject: [] });
	plan = new MirrorPlan({ scope, rules, reporter: new CrawlReporter(LOGGER) }, { depth: null, maxUrls: 100 });
	const downloader = { download: async () => download } as unknown as FileDownloader;
	styleSheets = [];
	const onStyleSheet = (item: MirrorItem, css: string): void => void styleSheets.push(`${item.url} ${css}`);
	saver = new MirrorSaver({ plan, store, downloader, logger: LOGGER, onStyleSheet });
});

afterEach(async () => {
	await rm(folder, { recursive: true, force: true });
});

/** Add a file to the plan. */
function addItem(path: string, changes: Partial<MirrorItem> = {}): MirrorItem {
	return Object.assign(plan.addFile(new URL(path, START), { depth: 0, use: "used", isCss: false })!, changes);
}

/** Set what the next download gives. */
async function setDownload(path: string, type: string, body: string | Buffer): Promise<void> {
	const { file } = await store.save([Buffer.from(body)], null);
	const finalUrl = new URL(path, START).href;
	const headers = { "content-type": type };
	const contentType = type.split(";")[0];
	const answer = { finalUrl, status: 200, headers, contentType, redirects: [], error: null, durationMs: 1 };
	download = { type: "saved", file: file!, answer };
}

describe("MirrorSaver", () => {
	it("saves a page from Chrome, unless it is too large", async () => {
		const [small, large] = [addItem("/small"), addItem("/large")];
		expect(await saver.saveShown(small, LOAD, "<p>", null)).toBe(true);
		expect(await saver.saveShown(large, LOAD, "x".repeat(101), null)).toBe(false);
		expect(small.result).toMatchObject({ type: "saved", content: { form: "shown", status: 200 } });
		expect(large.result).toMatchObject({ type: "skipped", reason: "max-size" });
	});

	it("records a file under the address it came from, and the redirect", async () => {
		const item = addItem("/old.png");
		await setDownload("/new.png", "image/png", "PNG");
		expect(await saver.saveSource(item)).toBe(true);
		expect(item.result).toEqual({ type: "moved" });
		expect(plan.getFindings().saved).toMatchObject([{ item: { url: `${START}new.png` } }]);
	});

	it("keeps one of two downloads of the same file", async () => {
		await setDownload("/a.png", "image/png", "1");
		await saver.saveSource(addItem("/a.png"));
		await setDownload("/a.png", "image/png", "2");
		await saver.saveSource(addItem("/b.png"));
		expect(await readdir(folder)).toHaveLength(1);
	});

	it("hands on style sheets, read in their page's character set", async () => {
		await setDownload("/a", "text/plain", Buffer.from("a { content: '\xc4' }", "latin1"));
		await saver.saveSource(addItem("/a", { isCss: true, charset: "windows-1251" }));
		await setDownload("/b", "text/css; charset=utf-8", "b {}");
		await saver.saveSource(addItem("/b"));
		await setDownload("/not-found", "text/html", "<p>");
		await saver.saveSource(addItem("/not-found", { isCss: true }));
		expect(styleSheets).toEqual([`${START}a a { content: 'Д' }`, `${START}b b {}`]);
	});

	it("saves a page that Chrome downloads as one, also from where it leads, and says why", async () => {
		await setDownload("/new", "text/html", "<p>");
		await saver.saveSource(addItem("/old", { isOpened: true }));
		// A link to it still gives it a turn in Chrome.
		plan.addPage(new URL("/new", START), 1);
		expect(plan.takeLevel()).toMatchObject([{ url: `${START}new`, isOpened: false }]);
		// One that a page only uses, such as in an <object>, is a file.
		await setDownload("/part", "text/html", "<p>");
		const used = addItem("/part");
		await saver.saveSource(used);
		expect(used.result).toMatchObject({ content: { isPage: false, note: undefined } });
		// Until a page leads there.
		await setDownload("/part", "text/html", "<p>");
		await saver.saveSource(addItem("/to-part", { isOpened: true }));
		const content = { isPage: true, note: expect.stringContaining("a download") as string };
		expect(plan.getFindings().saved).toMatchObject([
			{ item: { url: `${START}new` }, content },
			{ item: { url: `${START}part` }, content },
		]);
	});

	it("says what went wrong in Chrome's words when there was no answer", async () => {
		const item = addItem("/dead");
		const answer = { finalUrl: item.url, status: null, headers: {}, contentType: "", redirects: [], durationMs: 1 };
		download = { type: "failed", error: "ECONNREFUSED", answer: { ...answer, error: "ECONNREFUSED" } };
		await saver.saveSource(item, { pageProblem: "net::ERR_CONNECTION_REFUSED" });
		expect(item.result).toMatchObject({ type: "failed", error: "net::ERR_CONNECTION_REFUSED" });
	});

	it("leaves a page alone that is wanted as one", async () => {
		const item = addItem("/Node.js");
		await setDownload("/Node.js", "text/html", "");
		download = { type: "page", answer: download.answer };
		expect(await saver.saveSource(item, { isPageWanted: true })).toBe(false);
		expect(item.result).toBeNull();
	});
});

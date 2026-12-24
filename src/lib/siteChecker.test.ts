import type { ExtractedPage, PageLoad } from "../types/browser";
import type { CheckOptions } from "../types/crawl";
import type { CheckedUrl } from "../types/report";
import type { RobotsDecision } from "../types/robots";
import type { CrawlSession } from "./crawlSession";
import type { PageReading } from "./pageReading";
import type { CrawlFindings } from "./siteChecker";
import type { Page } from "playwright-core";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { sleep } from "./cancel";
import { CrawlReporter } from "./crawlProgress";
import { parseCrawlScope } from "./crawlScope";
import { MailChecker } from "./mailChecker";
import { readPage } from "./pageReading";
import { SiteChecker } from "./siteChecker";
import { getUrlKey } from "./url";

vi.mock("./pageReading", () => ({ readPage: vi.fn() }));

// A crawl in a real browser is tested in test/e2e/check.test.ts. These are the cases that need exact timing.

const SITE = "https://site.test";
const LOGGER = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };

/** What an address of the made-up site does. Without anything set: a page without links. */
type FakePage = {
	links?: string[];
	/** Files it uses. */
	files?: string[];
	/** Style sheets it uses. */
	sheets?: string[];
	/** Where it leads, by a redirect. */
	to?: string;
	/** Its text, when it is a style sheet. Given only to who asks for it. */
	css?: string;
	/** Null for no answer. */
	status?: number | null;
	type?: string;
	/** How long it takes, in milliseconds. */
	ms?: number;
	robots?: RobotsDecision;
	/** Why Chrome can't open it. */
	error?: string;
	/** Runs when it is asked for. */
	onRequest?: () => void;
};

let pages: Record<string, FakePage>;
/** What was opened or asked for, in order. */
let requests: string[];
let isRunning: boolean;
let stopper: AbortController;

beforeEach(() => {
	vi.clearAllMocks();
	pages = {};
	requests = [];
	isRunning = true;
	stopper = new AbortController();
});

/** Get an address in full. */
function toUrl(path: string): string {
	return new URL(path, SITE).href;
}

/** Follow an address to its last answer. */
async function answer(method: string, url: URL, isRead = false): Promise<Record<string, unknown>> {
	const redirects: Array<{ url: string; status: number }> = [];
	let key = getUrlKey(url);
	let hasFragment = false;
	requests.push(`${method} ${key.replace(SITE, "")}`);
	for (;;) {
		const page = pages[key.replace(SITE, "")] ?? { status: 404 };
		page.onRequest?.();
		stopper.signal.throwIfAborted();
		await sleep(page.ms ?? 1, stopper.signal);
		if (!page.to) {
			const { status = 200, type = "text/html" } = page;
			const result = { finalUrl: key, status, contentType: type, headers: {}, redirects, durationMs: 1 };
			return {
				...result,
				error: status === null ? "No" : null,
				failure: null,
				content: isRead ? (page.css ?? null) : null,
				hasFragment,
			};
		}
		redirects.push({ url: key, status: 301 });
		hasFragment ||= page.to.includes("#");
		key = getUrlKey(new URL(page.to, SITE));
	}
}

/** Make a crawl of the made-up site, without a browser. */
function makeSession(): CrawlSession {
	const visitor = {
		checkRobots: async (url: URL, isStart = false): Promise<RobotsDecision> =>
			(!isStart && pages[getUrlKey(url).replace(SITE, "")]?.robots) || { isAllowed: true },
		visit: async (url: URL, read: (page: Page, load: PageLoad) => Promise<unknown>) => {
			const { error } = pages[url.href.replace(SITE, "")] ?? {};
			const load = { ...(await answer("OPEN", url)), isHtml: true, isShown: () => true } as unknown as PageLoad;
			if (!isRunning) throw new Error("Target closed");
			if (error) return { load: null, error, isLost: false, durationMs: 1 };
			load.isHtml = load.contentType === "text/html";
			const { hasFragment } = load as unknown as { hasFragment: boolean };
			const page = { url: () => load.finalUrl + (hasFragment ? "#" : "") } as unknown as Page;
			return { load, durationMs: 1, content: await read(page, load) };
		},
	};
	const client = {
		request: (url: URL, { method, read }: { method: string; read?: unknown }) => answer(method, url, Boolean(read)),
	};
	const session = {
		signal: stopper.signal,
		visitor,
		client,
		isBrowserRunning: () => isRunning,
		stop: (reason: Error) => stopper.abort(reason),
		close: async () => {},
	};
	return session as unknown as CrawlSession;
}

/** Crawl the made-up site from its home page. */
async function crawl(options: Partial<CheckOptions> = {}): Promise<{
	findings: CrawlFindings;
	/** Get an address's record. */
	get: (path: string) => CheckedUrl | undefined;
	/** The address of each result, as they were told. */
	results: string[];
}> {
	vi.mocked(readPage).mockImplementation(async (_page, load): Promise<PageReading> => {
		const { links = [], files = [], sheets = [] } = pages[load.finalUrl.replace(SITE, "")] ?? {};
		const place = { text: "", rel: "", base: load.finalUrl, frameUrl: load.finalUrl };
		const content: ExtractedPage = {
			url: load.finalUrl,
			title: "",
			isNoindex: false,
			canonicalUrl: null,
			baseUrl: load.finalUrl,
			links: [
				...links.map((raw) => ({ ...place, raw, kind: "link" as const, tag: "a" })),
				...files.map((raw) => ({ ...place, raw, kind: "asset" as const, tag: "img" })),
				...sheets.map((raw) => ({ ...place, raw, kind: "asset" as const, tag: "link", rel: "stylesheet" })),
			],
			styles: [],
			ids: new Set(["part"]),
			unreadableFrames: [],
		};
		return { content, isWhole: true, crawl: "done", crawlError: null, nextUrl: null };
	});
	const settings = {
		startUrls: [toUrl("/")],
		depth: null,
		concurrency: 4,
		timeoutMs: 1000,
		maxUrls: 100,
		include: [],
		exclude: [],
		sameDomain: false,
		noExternal: false,
		checkAnchors: true,
		...options,
	} as unknown as CheckOptions;
	const results: string[] = [];
	const tools = {
		session: makeSession(),
		scope: parseCrawlScope(settings),
		mailChecker: new MailChecker(),
		reporter: new CrawlReporter(LOGGER, (event) => {
			if (event.type === "result") results.push(event.url);
		}),
		logger: LOGGER,
	};
	const findings = await new SiteChecker(tools, settings).runCrawl();
	return { findings, results, get: (path) => findings.urls.find(({ url }) => url === toUrl(path)) };
}

describe("SiteChecker", () => {
	it("counts a page's clicks along the shortest way, whichever link is read first", async () => {
		pages = {
			"/": { links: ["/quick", "/slow"] },
			"/quick": { links: ["/2"] },
			"/2": { links: ["/target"] },
			"/slow": { links: ["/target"], ms: 40 },
			"/target": { links: ["/behind"] },
			"/behind": {},
		};
		const { get } = await crawl({ depth: 3 });

		expect(get("/target")).toMatchObject({ depth: 2, crawl: "done" });
		expect(get("/behind")).toMatchObject({ depth: 3, crawl: "done" });
	});

	it("checks what is just past the depth without opening it, and doesn't go further", async () => {
		pages = {
			"/": { links: ["/1"] },
			"/1": { links: ["/past", "/gone", "/file", "/private", "/to-past"], files: ["/picture"] },
			"/past": { links: ["/never"] },
			"/file": { type: "text/plain" },
			"/private": { robots: { isAllowed: false, reason: "rule" } },
			"/to-past": { to: "/past" },
			"/picture": { type: "image/png" },
		};
		const { get, findings } = await crawl({ depth: 1 });

		expect(get("/past")).toMatchObject({
			status: "ok",
			kind: "page",
			depth: 2,
			method: "request",
			crawl: "past-depth",
		});
		expect(get("/gone")).toMatchObject({ status: "broken", kind: "page", crawl: null });
		expect(get("/file")).toMatchObject({ status: "ok", kind: "asset", crawl: null });
		expect(get("/private")).toMatchObject({ status: "skipped", reason: "robots.txt" });
		expect(get("/to-past")).toMatchObject({ status: "redirect", finalUrl: toUrl("/past") });
		expect(get("/picture")).toMatchObject({ status: "ok", kind: "asset" });
		expect(get("/never")).toBeUndefined();
		expect(findings.truncated).toBe(false);
		expect(requests.filter((request) => request.startsWith("OPEN"))).toEqual(["OPEN /", "OPEN /1"]);
	});

	it("reads a page once when an address that leads to it is opened first", async () => {
		pages = {
			"/": { links: ["/old", "/old2", "/new"] },
			"/old": { to: "/new" },
			"/old2": { to: "/new" },
			"/new": { links: ["/more"], ms: 5 },
			"/more": {},
		};
		const { get } = await crawl({ concurrency: 1 });

		expect(vi.mocked(readPage)).toHaveBeenCalledTimes(3);
		expect(requests).not.toContain("OPEN /new");
		expect(get("/old2")).toMatchObject({ status: "redirect", finalUrl: toUrl("/new") });
		expect(get("/new")).toMatchObject({ status: "ok", crawl: "done", referrerCount: 3 });
	});

	it("opens a page that only another site or a file-like address leads to", async () => {
		pages = {
			"/": { links: ["https://short.test/x", "/wiki/Node.js"] },
			"https://short.test/x": { to: "/hidden" },
			"/hidden": { links: ["/more"] },
			"/more": {},
			"/wiki/Node.js": { links: ["/wiki"] },
			"/wiki": {},
		};
		const { get } = await crawl();

		expect(get("/more")).toMatchObject({ status: "ok", crawl: "done" });
		expect(get("/wiki")).toMatchObject({ status: "ok", crawl: "done" });
		expect(get("/wiki/Node.js")).toMatchObject({ kind: "page", method: "browser", crawl: "done" });
	});

	it("opens an address that is a file on one page and a page on another", async () => {
		pages = {
			"/": { files: ["/both"], links: ["/1"] },
			"/both": { links: ["/more"] },
			"/1": { links: ["/both"], ms: 20 },
			"/more": {},
		};
		const { get, findings } = await crawl();

		expect(get("/both")).toMatchObject({ kind: "page", crawl: "done" });
		expect(get("/more")).toMatchObject({ status: "ok" });
		expect(findings.urls).toHaveLength(4);
	});

	it("asks robots.txt and the filters about where a redirect ends", async () => {
		pages = {
			"/": { links: ["/a", "/b", "/c", "/d"] },
			"/a": { to: "/private" },
			"/private": { links: ["/never"], robots: { isAllowed: false, reason: "rule" } },
			"/b": { to: "/excluded" },
			"/excluded": { links: ["/never"] },
			"/c": { to: "https://other.test/" },
			"https://other.test/": {},
			"/d": { to: "/no-robots" },
			"/no-robots": { robots: { isAllowed: false, reason: "unreachable", status: null, error: "refused" } },
		};
		const { get } = await crawl({ exclude: ["*/excluded"], noExternal: true });

		expect(["/a", "/b", "/c"].map((path) => get(path)?.status)).toEqual(["redirect", "redirect", "redirect"]);
		expect(get("/private")).toMatchObject({ status: "skipped", reason: "robots.txt" });
		// It has answered, so it isn't broken.
		expect(get("/no-robots")).toMatchObject({ status: "skipped", reason: "robots-unreachable" });
		expect(get("/excluded")).toMatchObject({ status: "skipped", reason: "excluded" });
		expect(get("https://other.test/")).toMatchObject({ status: "skipped", reason: "external" });
		expect(get("/never")).toBeUndefined();
	});

	it("crawls a site whose start address leads to its name with www, whatever the filters say", async () => {
		pages = {
			"/": { to: "https://www.site.test/home" },
			"https://www.site.test/home": { links: ["/docs/1", "/other"] },
			"https://www.site.test/docs/1": {},
		};
		const { get } = await crawl({ include: ["*/docs/*"] });

		expect(get("https://www.site.test/docs/1")).toMatchObject({ kind: "page", crawl: "done", depth: 1 });
		expect(get("https://www.site.test/other")).toMatchObject({ status: "skipped" });
		expect(LOGGER.warn).not.toHaveBeenCalled();
	});

	it("says so when the start address leads to another site", async () => {
		pages = { "/": { to: "https://other.test/" }, "https://other.test/": { links: ["/never"] } };
		const { findings } = await crawl();

		expect(findings.urls.map(({ status, kind }) => [status, kind])).toEqual([
			["redirect", "page"],
			["ok", "external"],
		]);
		expect(LOGGER.warn).toHaveBeenCalledWith(expect.stringContaining("leads to another site"));
	});

	it("doesn't call a page broken that opens, but not in Chrome", async () => {
		pages = {
			"/": { links: ["/busy", "/down", "/moved"] },
			"/busy": { error: "The page is too busy to be read." },
			"/down": { error: "net::ERR_FAILED", status: 500 },
			"/moved": { error: "Timeout", to: "/there" },
			"/there": {},
		};
		const { get } = await crawl();

		expect(get("/busy")).toMatchObject({
			status: "ok",
			kind: "page",
			crawl: "failed",
			crawlError: "The page is too busy to be read.",
		});
		expect(get("/down")).toMatchObject({ status: "broken", httpStatus: 500, crawl: null });
		expect(get("/moved")).toMatchObject({ status: "redirect", finalUrl: toUrl("/there") });
		expect(get("/there")).toMatchObject({ status: "ok", crawl: "done" });
	});

	it("shows a robots.txt that can't be read, and calls a site broken that isn't there", async () => {
		const reason = "unreachable" as const;
		const robots: RobotsDecision = { isAllowed: false, reason, status: null, error: "robots.txt: refused" };
		// These seem gone until a page, a file, a page that Chrome can't open or a redirect to nowhere answers there.
		const others = ["https://1.site.test/1", "https://2.site.test/1", "https://3.site.test/1", "https://4.site.test/1"];
		pages = {
			"/": {
				links: ["/a", "/b", "https://gone.site.test/", "/old", "/busy"].concat(others),
				files: [`${others[1]}.png`, `${others[3]}.zip`, "https://gone.site.test/a.png"],
			},
			"/a": { robots: { isAllowed: false, reason, status: 503, error: "robots.txt: HTTP 503" } },
			"/b": { robots },
			"https://gone.site.test/": { robots },
			"https://gone.site.test/a.png": { status: null },
			"/old": { to: `${others[0]}/2`, ms: 30 },
			[`${others[1]}.png`]: { type: "image/png", ms: 30 },
			"/busy": { error: "Timeout", to: `${others[2]}/2`, ms: 30 },
			[`${others[3]}.zip`]: { to: "https://dead.test/", ms: 30 },
			"https://dead.test/": { status: null },
		};
		for (const other of others) pages[other] = pages[`${other}/2`] = { robots };
		const { get, results } = await crawl({ sameDomain: true });

		expect(get("/a")).toMatchObject({ status: "skipped", reason: "robots-unreachable", error: "robots.txt: HTTP 503" });
		for (const path of ["/b", ...others]) {
			expect(get(path)).toMatchObject({
				status: "skipped",
				reason: "robots-unreachable",
				error: "robots.txt: refused",
			});
		}
		expect(get("https://gone.site.test/")).toMatchObject({ status: "broken", error: "robots.txt: refused" });
		// Told once, and the others once more when they turn out to be there.
		expect(results.filter((url) => url === "https://gone.site.test/")).toHaveLength(1);
		expect(others.map((other) => results.filter((url) => url === other).length)).toEqual([2, 2, 2, 2]);
	});

	it("looks up parts of pages only when asked, and only on pages it read", async () => {
		pages = {
			"/": { links: ["/1#part", "/1#gone", "#here", "/old#gone", "https://other.test/#x"] },
			"/1": {},
			"/old": { to: "/1" },
		};
		const { findings } = await crawl();

		expect(findings.brokenAnchors.map(({ to, fragment }) => to + fragment).sort()).toEqual([
			`${SITE}/1gone`,
			`${SITE}/here`,
			`${SITE}/oldgone`,
		]);
		expect((await crawl({ checkAnchors: false })).findings.brokenAnchors).toEqual([]);
	});

	it("looks up a part of a page behind a redirect that was only asked for, unless the redirect names its own", async () => {
		pages = {
			"/": { links: ["/new", "/1", "/old.js#gone", "/old.js#part", "/top#gone"] },
			"/new": {},
			"/1": { links: ["/past#gone", "/own#gone"] },
			"/old.js": { to: "/new" },
			"/past": { to: "/new" },
			"/own": { to: "/new#part" },
			// Opened in Chrome, and led to the top of the page.
			"/top": { to: "/new#" },
		};
		const { findings } = await crawl({ depth: 1 });

		expect(findings.brokenAnchors.map(({ to, fragment }) => `${to.replace(SITE, "")}#${fragment}`).sort()).toEqual([
			"/old.js#gone",
			"/past#gone",
		]);
	});

	it("asks robots.txt about a page past the depth that a redirect or a file's address turns out to be", async () => {
		const robots: RobotsDecision = { isAllowed: false, reason: "rule" };
		const gone: RobotsDecision = { isAllowed: false, reason: "unreachable", status: null, error: "refused" };
		pages = {
			"/": { links: ["/1"] },
			"/1": { links: ["/old", "/wiki/Node.js", "/old2", "/old3", "/old.pdf"] },
			"/old": { to: "/secret" },
			"/secret": { robots },
			"/wiki/Node.js": { robots },
			"/old2": { to: "/no-robots" },
			"/no-robots": { robots: gone },
			"/old3": { to: "/open" },
			"/open": {},
			"/old.pdf": { to: "/new.pdf" },
			"/new.pdf": { type: "application/pdf", robots },
		};
		const { get } = await crawl({ depth: 1 });

		expect(get("/old")).toMatchObject({ status: "redirect", finalUrl: toUrl("/secret") });
		expect(get("/secret")).toMatchObject({ status: "skipped", reason: "robots.txt", crawl: null });
		expect(get("/wiki/Node.js")).toMatchObject({ status: "skipped", reason: "robots.txt" });
		// It has answered, so it isn't broken.
		expect(get("/no-robots")).toMatchObject({ status: "skipped", reason: "robots-unreachable", error: "refused" });
		expect(get("/open")).toMatchObject({ status: "ok", crawl: "past-depth" });
		expect(get("/new.pdf")).toMatchObject({ status: "ok", kind: "asset" });
	});

	it("reads a style sheet for its links, whatever was known of it before", async () => {
		const css = (name: string): FakePage => ({ type: "", css: `a { background: url(/${name}.png) }` });
		pages = {
			// Linked first, then used while it is being checked, or long after.
			"/": { links: ["/now.css", "/theme", "/1"], sheets: ["/now.css", "/theme"], files: ["/later.css"] },
			"/1": { links: ["/2"], ms: 20 },
			"/2": { sheets: ["/later"] },
			"/now.css": css("now"),
			"/theme": { ...css("theme"), type: "text/plain" },
			"/later": css("later"),
			"/now.png": { type: "image/png" },
			"/theme.png": { type: "image/png" },
			"/later.png": { type: "image/png" },
		};
		pages["/"].links?.push("/moved.js");
		pages["/moved.js"] = { to: "/later" };
		const { get } = await crawl();

		expect(["/now.png", "/theme.png", "/later.png"].map((path) => get(path)?.status)).toEqual(["ok", "ok", "ok"]);
	});

	it("keeps what Chrome found when it reads a style sheet again, unless that fails", async () => {
		const css = "a { background: url(/a.png) }";
		let count = 0;
		pages = {
			"/": { links: ["/odd", "/plain", "/flaky.css"], sheets: ["/odd", "/plain"] },
			"/odd": { error: "Timeout", type: "", css },
			"/plain": { type: "text/plain", css: css.replace("/a", "/b"), links: ["/1"] },
			"/a.png": { type: "image/png" },
			"/b.png": { type: "image/png" },
			"/flaky.css": { type: "", ms: 0, onRequest: () => void (pages["/flaky.css"].status = count++ ? 500 : 200) },
			"/2": { sheets: ["/flaky.css"] },
		};
		pages["/"].links?.push("/2");
		const { get } = await crawl();

		expect(get("/odd")).toMatchObject({ status: "ok", kind: "page", crawl: "failed", crawlError: "Timeout" });
		expect(get("/plain")).toMatchObject({ status: "ok", kind: "asset", method: "browser", crawl: null });
		expect(["/a.png", "/b.png"].map((path) => get(path)?.status)).toEqual(["ok", "ok"]);
		expect(get("/flaky.css")).toMatchObject({ status: "broken", httpStatus: 500 });
	});

	it("doesn't call a page within the depth broken that has answered, when its robots.txt gives no answer", async () => {
		const robots: RobotsDecision = { isAllowed: false, reason: "unreachable", status: null, error: "refused" };
		pages = {
			"/": { links: ["/old", "https://short.test/x"] },
			"/old": { error: "Timeout", to: "/new" },
			"/new": { robots },
			"https://short.test/x": { to: "/new2" },
			"/new2": { robots },
		};
		const { get } = await crawl();

		for (const path of ["/new", "/new2"]) {
			expect(get(path)).toMatchObject({ status: "skipped", reason: "robots-unreachable", error: "refused" });
		}
	});

	it("tells once that a page may not be opened, also when a redirect leads to it first", async () => {
		const robots: RobotsDecision = { isAllowed: false, reason: "unreachable", status: null, error: "refused" };
		pages = { "/": { links: ["/old", "/new"] }, "/old": { to: "/new" }, "/new": { robots } };
		const { get, results } = await crawl({ concurrency: 1 });

		expect(get("/new")).toMatchObject({ status: "skipped", reason: "robots-unreachable" });
		expect(results.filter((url) => url === toUrl("/new"))).toHaveLength(1);
	});

	it("records where a style sheet leads when only the second request is redirected", async () => {
		let count = 0;
		pages = {
			"/": { links: ["/theme.css", "/1"] },
			"/theme.css": { type: "text/plain", onRequest: () => void (pages["/theme.css"].to = count++ ? "/real.css" : "") },
			"/1": { links: ["/2"], ms: 20 },
			"/2": { sheets: ["/theme.css"] },
			"/real.css": { type: "text/css", css: "a { background: url(/a.png) }" },
			"/a.png": { type: "image/png" },
		};
		const { get } = await crawl();

		expect(get("/theme.css")).toMatchObject({ status: "redirect", finalUrl: toUrl("/real.css") });
		expect(get("/real.css")).toMatchObject({ status: "ok", kind: "asset" });
		expect(get("/a.png")).toMatchObject({ status: "ok", referrers: [{ from: toUrl("/real.css") }] });
	});

	it("keeps where Chrome was led when a request for the same address isn't redirected", async () => {
		pages = {
			"/": { links: ["/odd"], sheets: ["/odd"] },
			"/odd": { onRequest: () => void (pages["/odd"].to = requests.at(-1) === "OPEN /odd" ? "/real.css" : "") },
			"/real.css": { type: "text/css" },
		};
		const { get } = await crawl();

		expect(requests).toContain("GET /odd");
		expect(get("/odd")).toMatchObject({ status: "redirect", finalUrl: toUrl("/real.css"), crawl: null });
		expect(get("/real.css")).toMatchObject({ status: "ok", kind: "asset" });
	});

	it("says that a page is unread when Chrome can't open it, also without a type", async () => {
		const error = "Timeout";
		pages = {
			"/": { links: ["/untyped", "/wiki/Node.js", "/file"] },
			"/untyped": { error, type: "" },
			"/wiki/Node.js": { error },
			"/file": { error, type: "application/pdf" },
		};
		const { get } = await crawl();

		const unread = { status: "ok", kind: "page", crawl: "failed", crawlError: error };
		expect(get("/untyped")).toMatchObject(unread);
		expect(get("/wiki/Node.js")).toMatchObject(unread);
		expect(get("/file")).toMatchObject({ status: "ok", kind: "asset", crawl: null });
	});

	it("keeps to the limit, and says once that there was more", async () => {
		pages = { "/": { links: ["/1", "/2", "/3", "/1#part"] }, "/1": { links: ["/4"] } };
		const { findings } = await crawl({ maxUrls: 3 });

		expect(findings.urls.map(({ url }) => url)).toEqual(["/", "/1", "/2"].map(toUrl));
		expect(findings.truncated).toBe(true);
		expect(LOGGER.warn).toHaveBeenCalledTimes(1);
	});

	it("leaves unchecked what it didn't reach when it is cancelled", async () => {
		pages = {
			"/": { links: ["/1", "/2", "/3"], files: ["/4"] },
			"/1": { onRequest: () => stopper.abort(new Error("cancelled")) },
		};
		const { findings, get } = await crawl({ concurrency: 1 });

		expect(findings).toMatchObject({ stopReason: "cancelled", stopError: null });
		expect(get("/")).toMatchObject({ status: "ok" });
		expect(["/1", "/2", "/3"].map((path) => get(path)?.status)).toEqual(["unchecked", "unchecked", "unchecked"]);
		expect(findings.urls.filter(({ status }) => status === "broken")).toEqual([]);
	});

	it("stops when the browser is gone, and blames no page for it", async () => {
		pages = { "/": { links: ["/1", "/2"] }, "/1": { onRequest: () => void (isRunning = false) } };
		const { findings, get } = await crawl({ concurrency: 1 });

		expect(findings).toMatchObject({ stopReason: "failed", stopError: "The browser stopped unexpectedly" });
		expect(["/1", "/2"].map((path) => get(path)?.status)).toEqual(["unchecked", "unchecked"]);
	});

	it("goes on when one check fails for a reason of its own, and shows the reason", async () => {
		pages = {
			"/": { links: ["/1", "/2"] },
			"/1": {
				onRequest: () => {
					throw new Error("a mistake");
				},
			},
			"/2": {},
		};
		const { findings, get } = await crawl();

		expect(get("/1")).toMatchObject({ status: "unchecked", error: "a mistake" });
		expect(get("/2")).toMatchObject({ status: "ok" });
		expect(findings.stopReason).toBeNull();
	});

	it("waits for mail links to be checked", async () => {
		pages = { "/": { links: ["mailto:a@site.test", "mailto:nobody", "mailto:a@site.test#x"] } };
		const { findings } = await crawl();

		expect(findings.urls.slice(1).map(({ url, status, kind, method }) => [url, status, kind, method])).toEqual([
			["mailto:a@site.test", "ok", "mailto", "mailto"],
			["mailto:nobody", "broken", "mailto", "mailto"],
		]);
	});
});

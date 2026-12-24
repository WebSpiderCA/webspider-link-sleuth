import type { BrowserSession } from "../../src/types/browser";
import type { FixtureSite } from "../fixtures/fixtureSite";
import type { Browser } from "playwright-core";

import { chromium } from "playwright-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { VERSION } from "../../src/lib/appInfo";
import { findBrowsers } from "../../src/lib/browserFinder";
import { sleep } from "../../src/lib/cancel";
import { stopRequests } from "../../src/lib/requestRules";
import { startFixtureSite } from "../fixtures/fixtureSite";
import { makePage } from "../fixtures/sampleSite";
import { startTestBrowser } from "../fixtures/testBrowser";

const COOKIE = { name: "login", value: "fixture-cookie-value" };

let site: FixtureSite;
let folder: string;
let sessions: BrowserSession[];

beforeEach(async () => {
	site = await startFixtureSite();
	folder = mkdtempSync(join(tmpdir(), "webspider-test-"));
	sessions = [];
	site.add("/", makePage("Home", ""));
});

afterEach(async () => {
	vi.restoreAllMocks();
	for (const session of sessions) await session.close();
	await site.close();
	rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
});

/** Start a browser that is closed after the test. */
async function start(options: Parameters<typeof startTestBrowser>[0] = {}): Promise<BrowserSession> {
	const session = await startTestBrowser(options);
	sessions.push(session);
	return session;
}

/** Keep each browser that is started from now on, to see whether it is closed. */
function watchBrowsers(): Browser[] {
	const browsers: Browser[] = [];
	const launch = chromium.launch.bind(chromium);
	vi.spyOn(chromium, "launch").mockImplementation(async (options) => {
		const browser = await launch(options);
		browsers.push(browser);
		return browser;
	});
	return browsers;
}

/** Open an address in a new page. */
async function open(session: BrowserSession, url: string): Promise<void> {
	const page = await session.newPage();
	await page.goto(url);
	await page.close();
}

describe("findBrowsers", () => {
	it("finds the browser the tests on this computer use", () => {
		expect(findBrowsers().length).toBeGreaterThan(0);
	});
});

describe("BrowserClient", () => {
	it("calls itself Chrome with our name, and doesn't hide that it is automated", async () => {
		const session = await start();
		const page = await session.context.newPage();
		await page.goto(site.getUrl("/"));
		const [request] = site.getRequests("/");

		expect(session.userAgent).toMatch(new RegExp(` Chrome/\\d+\\.0\\.0\\.0 .* WebSpiderLinkSleuth/${VERSION}$`));
		expect(request.headers["user-agent"]).toBe(session.userAgent);
		expect(await page.evaluate(() => [navigator.userAgent, navigator.webdriver])).toEqual([session.userAgent, true]);
	});

	it("uses the same user agent for requests outside pages", async () => {
		const session = await start({ userAgent: "Mine/1.0" });
		await session.context.request.get(site.getUrl("/"));
		await open(session, site.getUrl("/"));

		expect(site.getRequests("/").map((request) => request.headers["user-agent"])).toEqual(["Mine/1.0", "Mine/1.0"]);
	});

	it("keeps Chrome's sandbox on", async () => {
		const launch = vi.spyOn(chromium, "launch");
		await start();

		expect(launch.mock.lastCall?.[0]).toMatchObject({ chromiumSandbox: true, handleSIGINT: false });
	});

	it("sends the language", async () => {
		await open(await start({ locale: "fr-CA" }), site.getUrl("/"));

		expect(site.getRequests("/")[0].headers["accept-language"]).toMatch(/^fr-CA/);
	});

	it("sends the user's headers to the site being checked, and to no other", async () => {
		site.add("/", makePage("Home", `<img src="/own.png"><img src="${site.getOtherSiteUrl("/theirs.png")}">`));
		const session = await start({ headers: { "X-Pass": "open" }, isOwnUrl: (url) => url.hostname === "127.0.0.1" });
		await open(session, site.getUrl("/"));

		expect(site.getRequests("/")[0].headers["x-pass"]).toBe("open");
		expect(site.getRequests("/own.png")[0].headers["x-pass"]).toBe("open");
		expect(site.getRequests("/theirs.png")[0].headers["x-pass"]).toBeUndefined();
		expect(session.getOwnHeaders(new URL(site.getUrl("/a")))).toEqual({ "x-pass": "open" });
		expect(session.getOwnHeaders(new URL(site.getOtherSiteUrl("/a")))).toEqual({});
	});

	it("looks at each step of a redirect: headers go to the user's site only, wherever it comes from", async () => {
		const kinds = ["page", "style", "image", "script"];
		for (const kind of kinds) site.add(`/away-${kind}`, { redirectTo: site.getOtherSiteUrl(`/theirs-${kind}`) });
		site.add("/theirs-page", makePage("Theirs", ""));
		site.add("/back", { redirectTo: site.getUrl("/own-by-theirs") });
		site.add("/on", { redirectTo: "/own-by-own" });
		const head = `<link rel="stylesheet" href="/away-style"><script src="/away-script"></script>`;
		const images = ["/away-image", site.getOtherSiteUrl("/back"), "/on"].map((src) => `<img src="${src}">`).join("");
		site.add("/", makePage("Home", images, head));
		const session = await start({ headers: { "X-Pass": "open" }, isOwnUrl: (url) => url.hostname === "127.0.0.1" });
		await open(session, site.getUrl("/"));
		await open(session, site.getUrl("/away-page"));

		const passes = new Map(site.getRequests().map(({ path, headers }) => [path, headers["x-pass"]]));
		for (const kind of kinds) {
			expect(passes.get(`/away-${kind}`)).toBe("open");
			expect(passes.has(`/theirs-${kind}`)).toBe(true);
			expect(passes.get(`/theirs-${kind}`)).toBeUndefined();
		}
		expect([passes.get("/own-by-theirs"), passes.get("/own-by-own")]).toEqual(["open", "open"]);
	});

	it("stops a page that keeps asking, before it is closed", async () => {
		const script = `let count = 0; setInterval(() => { fetch("/news?" + count++); new Image().src = "/own.png?" + count; }, 5);`;
		site.add("/", makePage("Home", `<script>${script}</script>`));
		const session = await start({ headers: { "X-Pass": "open" } });
		const page = await session.newPage();
		await page.goto(site.getUrl("/"));
		await vi.waitFor(() => expect(site.getRequests("/news?5")).toHaveLength(1));
		await stopRequests(page);
		// Those that were on their way.
		await sleep(300);
		const count = site.getRequests().length;
		await sleep(300);

		expect(site.getRequests()).toHaveLength(count);
		await page.close();
		await sleep(300);
		expect(site.getRequests()).toHaveLength(count);
		expect(site.getRequests().filter(({ headers }) => headers["x-pass"] !== "open")).toEqual([]);
	});

	it("sends the cookies to the start addresses only", async () => {
		const session = await start({ cookies: [COOKIE], startUrls: [new URL(site.getUrl("/deep/page"))] });
		await open(session, site.getUrl("/"));
		await open(session, site.getOtherSiteUrl("/"));

		expect(site.getRequests("/").map((request) => request.headers.cookie)).toEqual([
			`${COOKIE.name}=${COOKIE.value}`,
			undefined,
		]);
	});

	it("logs in where the start address is, and nowhere else", async () => {
		site.add("/login.html", ({ headers }) =>
			headers.authorization
				? makePage("Welcome", `<img src="/login.png"><img src="${site.getOtherSiteUrl("/login.png")}">`)
				: { status: 401, headers: { "www-authenticate": "Basic realm=test" } },
		);
		site.add("/login.png", ({ headers }) =>
			headers.authorization ? { status: 204 } : { status: 401, headers: { "www-authenticate": "Basic realm=test" } },
		);
		const login = { origin: new URL(site.getUrl("/")).origin, username: "someone", password: "test word" };
		await open(await start({ login }), site.getUrl("/login.html"));

		const getLogins = (host: string): unknown[] =>
			site
				.getRequests("/login.png")
				.filter((request) => request.host === host)
				.map((request) => request.headers.authorization)
				.filter(Boolean);
		await expect.poll(() => getLogins("127.0.0.1")).toEqual([`Basic ${btoa("someone:test word")}`]);
		expect(getLogins("localhost")).toEqual([]);
	});

	it("leaves images out when asked, but not the rest", async () => {
		site.add("/", makePage("Home", '<img src="/a.png">', '<link rel="stylesheet" href="/a.css">'));
		await open(await start({ blockMedia: true }), site.getUrl("/"));

		expect(site.getRequests("/a.css")).toHaveLength(1);
		expect(site.getRequests("/a.png")).toHaveLength(0);
	});

	it("doesn't let a page install a service worker", async () => {
		site.add("/worker.js", { type: "text/javascript", body: "" });
		const session = await start();
		const page = await session.context.newPage();
		await page.goto(site.getUrl("/"));
		await page.evaluate(() => navigator.serviceWorker.register("/worker.js"));

		expect(site.getRequests("/worker.js")).toHaveLength(0);
	});

	it("is gone after closing, however often that is asked", async () => {
		const session = await start();
		const page = await session.context.newPage();
		expect(session.isRunning()).toBe(true);
		await Promise.all([session.close(), session.close()]);

		expect(session.isRunning()).toBe(false);
		expect(page.isClosed()).toBe(true);
	});

	it("closes with a page that is too busy to answer", async () => {
		site.add("/busy", makePage("Busy", "<script>onload = () => setTimeout(() => { while (true); }, 50);</script>"));
		const session = await start();
		const page = await session.context.newPage();
		await page.goto(site.getUrl("/busy"));
		await session.close();

		expect(session.isRunning()).toBe(false);
	});

	it("says when the browser has crashed", async () => {
		const session = await start();
		const devTools = await session.context.browser()?.newBrowserCDPSession();
		// It never answers: the browser is gone.
		void devTools?.send("Browser.crash").catch(() => {});

		await expect.poll(() => session.isRunning(), { timeout: 10_000 }).toBe(false);
		await expect(session.close()).resolves.toBeUndefined();
	});

	it("leaves no browser running when a cookie is refused, and doesn't show its value", async () => {
		const browsers = watchBrowsers();
		const cookies = [{ name: "bad;name", value: COOKIE.value }];
		const starting = start({ cookies, startUrls: [new URL(site.getUrl("/"))] });

		await expect(starting).rejects.toThrow('The browser refused the cookie "bad;name".');
		await expect(starting).rejects.not.toThrow(COOKIE.value);
		expect(browsers.map((browser) => browser.isConnected())).toEqual([false]);
	});

	it("leaves no browser running when the crawl is cancelled during the start", async () => {
		const browsers = watchBrowsers();
		const controller = new AbortController();
		const starting = start({ signal: controller.signal });
		controller.abort(new Error("stopped"));

		await expect(starting).rejects.toThrow("stopped");
		expect(browsers.map((browser) => browser.isConnected())).toEqual([false]);
	});
});

describe("BrowserClient with a profile", () => {
	it("keeps logins from run to run, and what is in the folder", async () => {
		site.add("/login", { body: makePage("Login", ""), headers: { "set-cookie": "user=me; Max-Age=600" } });
		const note = join(folder, "note.txt");
		writeFileSync(note, "mine");
		const first = await start({ profileDir: folder });
		await open(first, site.getUrl("/login"));
		await first.close();
		const second = await start({ profileDir: folder });
		await open(second, site.getUrl("/"));
		await second.close();

		expect(site.getRequests("/")[0].headers.cookie).toBe("user=me");
		expect(existsSync(note)).toBe(true);
	});

	it("learns the version from a browser of its own, without asking the program", async () => {
		const browsers = watchBrowsers();
		const session = await start({ profileDir: folder });

		expect(session.userAgent).toMatch(/ Chrome\/\d+\.0\.0\.0 /);
		expect(browsers.map((browser) => browser.isConnected())).toEqual([false]);
		await open(session, site.getUrl("/"));
		expect(site.getRequests("/")[0].headers["user-agent"]).toBe(session.userAgent);
	});

	it("refuses a profile that is open, and leaves its browser alone", async () => {
		const first = await start({ profileDir: folder });
		const pageCount = first.context.pages().length;

		await expect(start({ profileDir: folder })).rejects.toThrow("is open in a browser");
		expect(first.isRunning()).toBe(true);
		expect(first.context.pages()).toHaveLength(pageCount);
	});
});

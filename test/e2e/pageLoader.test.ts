import type { BrowserSession, PageLoad } from "../../src/types/browser";
import type { FixtureSite } from "../fixtures/fixtureSite";
import type { Page } from "playwright-core";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { sleep } from "../../src/lib/cancel";
import { extractPage } from "../../src/lib/pageExtractor";
import { LostPageError, loadPage } from "../../src/lib/pageLoader";
import { PagePool } from "../../src/lib/pagePool";
import { startFixtureSite } from "../fixtures/fixtureSite";
import { makePage } from "../fixtures/sampleSite";
import { startTestBrowser } from "../fixtures/testBrowser";

const TIMEOUT_MS = 20_000;
/** Longer than any test waits. */
const HANGING = { delayMs: 120_000 };

let site: FixtureSite;
let session: BrowserSession;
let pool: PagePool;

beforeAll(async () => {
	site = await startFixtureSite();
	session = await startTestBrowser();
	pool = new PagePool(session.context, 4);
	site.add("/next.html", makePage("Next", ""));
	site.add("/hang", HANGING);
});

afterAll(async () => {
	await session?.close();
	await site?.close();
});

/** Open a path of the site in a page of its own. */
async function load(path: string, timeoutMs = TIMEOUT_MS, waitMs = 0): Promise<PageLoad & { title: string }> {
	return pool.run(async (page: Page) => {
		const result = await loadPage(page, site.getUrl(path), { timeoutMs, waitMs });
		return { ...result, title: await page.title() };
	});
}

describe("loadPage", () => {
	it("describes a page", async () => {
		site.add("/a.html", { body: makePage("A", ""), type: "Text/HTML; charset=utf-8", headers: { "X-Test": "yes" } });

		expect(await load("/a.html#part")).toMatchObject({
			finalUrl: site.getUrl("/a.html"),
			status: 200,
			contentType: "text/html",
			redirects: [],
			isHtml: true,
			isComplete: true,
			title: "A",
		});
		expect((await load("/a.html")).headers["x-test"]).toBe("yes");
	});

	it("waits for what the page adds by itself", async () => {
		site.add("/data", { body: "Fetched", type: "text/plain", delayMs: 300 });
		site.add(
			"/fetch.html",
			makePage("Fetch", "<script>fetch('/data').then((r) => r.text()).then((t) => { document.title = t; })</script>"),
		);

		expect((await load("/fetch.html")).title).toBe("Fetched");
	});

	it("opens an address with a user name and password, and leaves them out of the result", async () => {
		site.add("/login.html", ({ headers }) =>
			headers.authorization
				? makePage("Welcome", "")
				: { status: 401, headers: { "www-authenticate": "Basic" }, body: makePage("Refused", "") },
		);
		const url = new URL(site.getUrl("/login.html"));
		url.username = "someone";
		url.password = "test";
		const result = await pool.run((page) => loadPage(page, url.href, { timeoutMs: TIMEOUT_MS }));

		expect(result).toMatchObject({ finalUrl: site.getUrl("/login.html"), status: 200, isHtml: true, redirects: [] });
	});

	it("lists the redirects before the page", async () => {
		site.add("/r1", { redirectTo: "/r2", status: 301 });
		site.add("/r2", { redirectTo: "/next.html" });

		expect(await load("/r1")).toMatchObject({
			finalUrl: site.getUrl("/next.html"),
			status: 200,
			redirects: [
				{ url: site.getUrl("/r1"), status: 301 },
				{ url: site.getUrl("/r2"), status: 302 },
			],
		});
	});

	it.each([
		["with a body", makePage("Choices", "")],
		["without a body", undefined],
	])("doesn't take a status that Chrome doesn't follow for a redirect, %s", async (_name, body) => {
		site.add("/choices", { status: 300, headers: { location: "/next.html" }, body });

		expect(await load("/choices")).toMatchObject({
			finalUrl: site.getUrl("/choices"),
			status: 300,
			redirects: [],
			isHtml: true,
		});
	});

	it.each([
		["a refresh", '<meta http-equiv="refresh" content="0; url=/r2">', ""],
		["a script", "", "<script>location.href = '/r2';</script>"],
	])("takes %s that sends the browser on as a redirect", async (_name, head, body) => {
		site.add("/r2", { redirectTo: "/next.html" });
		site.add("/moving.html", makePage("Moving", `${body}<a href="/never">Not here</a>`, head));

		expect(await load("/moving.html")).toMatchObject({
			finalUrl: site.getUrl("/next.html"),
			title: "Next",
			redirects: [
				{ url: site.getUrl("/moving.html"), status: 200 },
				{ url: site.getUrl("/r2"), status: 302 },
			],
		});
	});

	it("follows a page that sends the browser on before it has loaded", async () => {
		const head = "<script>location.href = '/next.html';</script><script src='/slow.js'></script>";
		site.add("/slow.js", { type: "text/javascript", body: "", delayMs: 1500 });
		site.add("/early.html", makePage("Early", "", head));

		expect(await load("/early.html")).toMatchObject({ finalUrl: site.getUrl("/next.html"), title: "Next" });
	});

	it("fails when a page sends the browser on to an address that doesn't open", async () => {
		site.add("/dropped", { drop: "before" });
		site.add("/lost.html", makePage("Lost", "<script>location.href = '/dropped';</script><a href='/a'>A</a>"));

		await expect(load("/lost.html")).rejects.toThrow("didn't open");
		await expect(load("/lost.html")).rejects.toBeInstanceOf(LostPageError);
	});

	it("follows a page that sends the browser on while it is being read", async () => {
		// Asking for the page's type starts it, and gets no answer before the next page is there.
		const getter = "get() { location.href = '/next.html'; return new Promise(() => {}); }";
		const script = `<script>Object.defineProperty(document, "contentType", { ${getter} });</script>`;
		site.add("/reading.html", makePage("Reading", script));

		expect(await load("/reading.html")).toMatchObject({
			finalUrl: site.getUrl("/next.html"),
			title: "Next",
			isHtml: true,
			isComplete: true,
			redirects: [{ url: site.getUrl("/reading.html"), status: 200 }],
		});
	});

	it("reads the whole page that comes when the time is already up", async () => {
		const getter = "get() { location.href = '/in-parts.html'; return new Promise(() => {}); }";
		const script = `<script>Object.defineProperty(document, "contentType", { ${getter} });</script>`;
		const body = `<title>Part</title><p>${"x".repeat(5000)}</p><script>document.title = "Whole";</script>`;
		site.add("/in-parts.html", { body, bodyDelayMs: 300 });
		site.add("/never-loads.html", makePage("Never loads", `<img src="/hang">${script}`));

		expect(await load("/never-loads.html", 1500)).toMatchObject({
			finalUrl: site.getUrl("/in-parts.html"),
			title: "Whole",
			isHtml: true,
			isComplete: false,
			redirects: [{ url: site.getUrl("/never-loads.html"), status: 200 }],
		});
	});

	it("waits for the page that comes during the extra wait", async () => {
		const fetching = "<script>fetch('/slow').then(() => { document.title = 'Ready'; })</script>";
		site.add("/slow", { type: "text/plain", body: "", delayMs: 700 });
		site.add("/slow.html", makePage("Not ready", fetching));
		site.add(
			"/late.html",
			makePage("Late", "<script>setTimeout(() => { location.href = '/slow.html'; }, 900)</script>"),
		);

		expect(await load("/late.html", TIMEOUT_MS, 700)).toMatchObject({
			finalUrl: site.getUrl("/slow.html"),
			title: "Ready",
			isComplete: true,
		});
	});

	it("fails when a page never stops sending the browser on", async () => {
		const getter = "get() { location.reload(); return new Promise(() => {}); }";
		const script = `<script>Object.defineProperty(document, "contentType", { ${getter} });</script>`;
		site.add("/endless.html", makePage("Endless", script));

		const loading = load("/endless.html", 1500);
		await expect(loading).rejects.toThrow("sent the browser on, and the next one couldn't be read");
		await expect(loading).rejects.toBeInstanceOf(LostPageError);
	});

	it.each([
		["stays when the next answer has no content", 204, { status: 200, isHtml: true, redirects: [] }],
		["is gone when the next answer is an error without a body", 410, { status: 410, isHtml: false }],
	])("tells two answers for one address apart: the page %s", async (_name, status, expected) => {
		let count = 0;
		site.add("/again.html", () =>
			count++ === 0 ? makePage("Again", "<script>onload = () => location.reload();</script>") : { status },
		);

		expect(await load("/again.html")).toMatchObject({ finalUrl: site.getUrl("/again.html"), ...expected });
	});

	it.each([
		["an answer without content", { status: 204 }],
		["a download", { type: "application/zip", body: "zip" }],
	])("doesn't take %s for the page when a script then shows its address", async (_name, answer) => {
		const script = `onload = () => {
			location.href = "/aside";
			setTimeout(() => history.pushState({}, "", "/aside"), 300);
		};`;
		site.add("/aside", answer);
		site.add("/stays.html", makePage("Stays", `<script>${script}</script>`));

		expect(await load("/stays.html")).toMatchObject({
			finalUrl: site.getUrl("/stays.html"),
			status: 200,
			contentType: "text/html",
			redirects: [],
		});
	});

	it.each([
		["a download", { type: "application/zip", body: "zip" }],
		["an answer without content", { status: 204 }],
	])("reads as much as Chrome shows of a page whose script starts %s while it loads", async (_name, answer) => {
		const start = "<a href='/before'>Before</a><script>location.href = '/aside';</script>";
		site.add("/aside", answer);
		site.add("/start.html", { body: makePage("Start", `${start}<p>${"x".repeat(5000)}</p>`), bodyDelayMs: 300 });
		const startedAt = performance.now();
		const content = await pool.run(async (page) => {
			const result = await loadPage(page, site.getUrl("/start.html"), { timeoutMs: TIMEOUT_MS });
			return { ...result, links: (await extractPage(page, { timeoutMs: TIMEOUT_MS })).links };
		});

		expect(content).toMatchObject({
			finalUrl: site.getUrl("/start.html"),
			status: 200,
			isHtml: true,
			isComplete: false,
			isCutOff: true,
			redirects: [],
			links: [{ raw: "/before" }],
		});
		expect(performance.now() - startedAt).toBeLessThan(TIMEOUT_MS / 2);
	});

	it("doesn't wait for pictures that Chrome gave up for a download", async () => {
		const script = `<script>addEventListener("DOMContentLoaded", () => { location.href = "/aside"; });</script>`;
		site.add("/aside", { type: "application/zip", body: "zip" });
		site.add("/ready.html", makePage("Ready", `<img src="/hang"><a href="/a">A</a>`, script));
		const startedAt = performance.now();

		expect(await load("/ready.html")).toMatchObject({ status: 200, isComplete: false, isCutOff: false });
		expect(performance.now() - startedAt).toBeLessThan(TIMEOUT_MS / 2);
	});

	it("waits for the page that a script went to after it gave up another address", async () => {
		site.add("/slow-next.html", { body: makePage("Slow next", ""), delayMs: 700 });
		const script =
			"<script>location.href = '/hang'; setTimeout(() => { location.href = '/slow-next.html'; }, 50);</script>";
		site.add("/twice.html", makePage("Twice", `${script}<script src="/hang"></script>`));

		expect(await load("/twice.html")).toMatchObject({ finalUrl: site.getUrl("/slow-next.html"), isCutOff: false });
	});

	it("says whether the page still shows the answer", async () => {
		const later = (target: string): string =>
			`<script>setTimeout(() => { location.href = '${target}'; }, 2500);</script>`;
		site.add("/moves.html", makePage("Moves", later("/next.html")));
		site.add("/dies.html", makePage("Dies", later("http://127.0.0.1:1/")));
		const getShown = (path: string): Promise<boolean[]> =>
			pool.run(async (page) => {
				const result = await loadPage(page, site.getUrl(path), { timeoutMs: TIMEOUT_MS });
				const before = result.isShown();
				await sleep(3000);
				return [before, result.isShown()];
			});

		expect(await Promise.all(["/next.html", "/moves.html", "/dies.html"].map(getShown))).toEqual([
			[true, true],
			[true, false],
			[true, false],
		]);
	});

	it("keeps the address of a page that only changes what the address bar shows", async () => {
		site.add("/app.html", makePage("App", "<script>history.pushState({}, '', '/app/home');</script>"));

		expect(await load("/app.html")).toMatchObject({ finalUrl: site.getUrl("/app.html"), redirects: [], title: "App" });
	});

	it.each([404, 500])("gives the status of an error page, with and without a body (%d)", async (status) => {
		site.add("/error.html", { status, body: makePage("Error", "") });
		site.add("/empty", { status });

		expect(await load("/error.html")).toMatchObject({ status, isHtml: true });
		expect(await load("/empty")).toMatchObject({ status, isHtml: false, finalUrl: site.getUrl("/empty") });
	});

	it("gives the status of an error without a body that a page sent the browser on to", async () => {
		site.add("/gone", { status: 410 });
		site.add("/to-gone.html", makePage("To gone", "<script>location.href = '/gone';</script>"));

		expect(await load("/to-gone.html")).toMatchObject({
			finalUrl: site.getUrl("/gone"),
			status: 410,
			isHtml: false,
			redirects: [{ url: site.getUrl("/to-gone.html"), status: 200 }],
		});
	});

	it.each([
		["a download", { type: "application/zip", body: Buffer.from("zip") }, "application/zip"],
		[
			"a page sent as a file",
			{ body: "<a href='/a'>A</a>", headers: { "content-disposition": "attachment" } },
			"text/html",
		],
		["an image", { type: "image/svg+xml", body: "<svg xmlns='http://www.w3.org/2000/svg'/>" }, "image/svg+xml"],
		["text", { type: "text/plain", body: "<a href='/a'>A</a>" }, "text/plain"],
		["a PDF", { type: "application/pdf", body: "%PDF-1.4\n%%EOF" }, "application/pdf"],
	])("doesn't take %s for a page", async (_name, answer, contentType) => {
		site.add("/file", answer);

		expect(await load("/file")).toMatchObject({ status: 200, contentType, isHtml: false });
	});

	it("gives the status of an answer without content", async () => {
		site.add("/nothing", { status: 204 });

		expect(await load("/nothing")).toMatchObject({ status: 204, isHtml: false });
	});

	it("uses the browser's own guess when the server doesn't say what it sends", async () => {
		site.add("/unlabelled", { body: "<!doctype html><title>Page</title>", type: "" });

		expect(await load("/unlabelled")).toMatchObject({ contentType: "text/html", isHtml: true, title: "Page" });
	});

	it("reads a page although one of its images never arrives", async () => {
		site.add("/image.html", makePage("Image", '<img src="/hang">'));

		expect(await load("/image.html", 1500)).toMatchObject({ status: 200, isHtml: true, isComplete: false });
	});

	it("fails when the page itself never arrives, or the connection breaks", async () => {
		site.add("/dropped", { drop: "before" });

		await expect(load("/hang", 500)).rejects.toThrow("Timeout 500ms exceeded");
		await expect(load("/dropped")).rejects.toThrow("net::ERR_EMPTY_RESPONSE");
	});

	it("fails when the page is too busy to answer", async () => {
		site.add(
			"/busy.html",
			makePage("Busy", "<script>addEventListener('load', () => setTimeout(() => { while (true); }, 50));</script>"),
		);
		const loading = pool.run((page) => loadPage(page, site.getUrl("/busy.html"), { timeoutMs: 1500 }));

		await expect(loading).rejects.toThrow("too busy");
	});

	it("stops at once when the crawl is cancelled", async () => {
		const controller = new AbortController();
		const loading = pool.run((page) =>
			loadPage(page, site.getUrl("/hang"), { timeoutMs: TIMEOUT_MS, signal: controller.signal }),
		);
		setTimeout(() => controller.abort(new Error("stopped")), 300);
		const startedAt = performance.now();

		await expect(loading).rejects.toThrow("stopped");
		expect(performance.now() - startedAt).toBeLessThan(TIMEOUT_MS / 2);
	});
});

describe("PagePool in a browser", () => {
	it("answers dialogs, and closes the windows a page opens", async () => {
		site.add(
			"/windows.html",
			makePage("Windows", "<script>window.open('/next.html'); document.title = String(confirm('Sure?'));</script>"),
		);

		expect((await load("/windows.html")).title).toBe("false");
		await expect.poll(() => session.context.pages().length).toBe(0);
	});

	it("fails a task whose page has crashed, and gives the next one a new page", async () => {
		const single = new PagePool(session.context, 1);
		const crashing = single.run(async (page) => {
			await loadPage(page, site.getUrl("/next.html"), { timeoutMs: TIMEOUT_MS });
			const devTools = await session.context.newCDPSession(page);
			// It never answers: the page is gone.
			void devTools.send("Page.crash").catch(() => {});
			// Linux can take long to say that a page has crashed. The time limit then ends the wait.
			return extractPage(page, { timeoutMs: 3000 });
		});

		await expect(crashing).rejects.toThrow(/crashed|too busy/);
		await expect(
			single.run((page) => loadPage(page, site.getUrl("/next.html"), { timeoutMs: TIMEOUT_MS })),
		).resolves.toMatchObject({ status: 200 });
	});
});

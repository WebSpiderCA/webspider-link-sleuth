import type { MirrorManifest } from "../../src/types/mirror";
import type { BrowserSession } from "../../src/types/browser";
import type { CrawlEvent } from "../../src/types/crawl";
import type { FixtureSite } from "../fixtures/fixtureSite";

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { startFixtureSite } from "../fixtures/fixtureSite";
import { listFiles, LOGGER, runMirror } from "../fixtures/mirrorRun";
import { addSamplePages, makePage, PNG_BYTES, VIDEO_LENGTH } from "../fixtures/sampleSite";
import { startTestBrowser } from "../fixtures/testBrowser";

const PNG = { type: "image/png", body: PNG_BYTES };
const FILM = Buffer.alloc(VIDEO_LENGTH, "film");

let browser: BrowserSession;
let site: FixtureSite;
let folder: string;

beforeAll(async () => {
	browser = await startTestBrowser();
	await browser.context.setOffline(true);
});

afterAll(async () => {
	await browser?.close();
});

beforeEach(async () => {
	vi.clearAllMocks();
	site = await startFixtureSite();
	folder = await mkdtemp(join(tmpdir(), "webspider-mirror-"));
});

afterEach(async () => {
	await site.close();
	await rm(folder, { recursive: true, force: true });
});

/** Get a saved file's path in the folder, by its path on the site, or undefined when it isn't saved. */
function findPath({ entries }: MirrorManifest, url: string): string | undefined {
	return entries.find((entry) => entry.url === url || entry.redirectedFrom.includes(url))?.relPath;
}

/** Read a saved file by its path on the site. */
async function readSaved(manifest: MirrorManifest, path: string): Promise<Buffer> {
	const relPath = findPath(manifest, site.getUrl(path));
	if (!relPath) throw new Error(`Not saved: ${path}`);
	return readFile(join(folder, relPath));
}

/** Get why an address was left out or failed. */
function findReason({ errors, skipped }: MirrorManifest, url: string): string | undefined {
	return errors.find((item) => item.url === url)?.error ?? skipped.find((item) => item.url === url)?.reason;
}

describe("a mirror", () => {
	it("works from disk in Chrome with the network off", async () => {
		const cdn = (path: string): string => site.getOtherSiteUrl(path);
		// Its pages are in an old character set, and so are the script and the style sheet that don't say theirs.
		site.add("/", {
			type: "text/html; charset=windows-1251",
			body: Buffer.from(
				`<!DOCTYPE html><title>\xc3\xeb\xe0\xe2\xed\xe0\xff</title><link rel="stylesheet" href="${cdn("/cdn/main.css")}">
				<body><p id="styled">x</p><img id="picture" src="/img/logo.png"><iframe id="frame" src="/frame.html"></iframe>
				<video src="/film.mp4" preload="auto" autoplay muted></video><a id="next" href="/old-about">About</a>
				<a id="online" href="/gone.html">Gone</a><script src="/app.js"></script>`,
				"latin1",
			),
		});
		site.add("/app.js", {
			type: "text/javascript",
			body: Buffer.from(
				`document.body.dataset.said = "\xc4\xe0"; new Image().src = "/img/by-script.png";
				if (!document.getElementById("built")) document.body.insertAdjacentHTML("beforeend", '<a id="built" href="/built.html">Built</a>');`,
				"latin1",
			),
		});
		site.add("/cdn/main.css", {
			type: "text/css",
			body: Buffer.from('@import "more"; #styled::before { content: "\xc4\xe0" }', "latin1"),
		});
		site.add("/cdn/more", { type: "text/plain", body: "#styled { color: rgb(1, 2, 3); background: url(back.png) }" });
		site.add("/film.mp4", { type: "video/mp4", body: FILM, hasRanges: true });
		site.add("/old-about", { redirectTo: "/about.html" });
		site.add("/about.html", makePage("About", '<p id="end">End</p>'));
		site.add("/built.html", makePage("Built", ""));
		site.add("/frame.html", makePage("Frame", '<img src="/img/in-frame.png">'));
		for (const path of ["/img/logo.png", "/img/by-script.png", "/img/in-frame.png", "/cdn/back.png"])
			site.add(path, PNG);

		const { manifest, homePath } = await runMirror(site.getUrl("/"), folder);

		expect(manifest).toMatchObject({
			state: "finished",
			stopReason: null,
			summary: { pages: 4, assets: 8, errors: 1 },
		});
		expect((await readSaved(manifest, "/film.mp4")).equals(FILM)).toBe(true);
		// Chrome did ask for pieces: that is what the prototype saved.
		expect(site.getRequests("/film.mp4").some(({ headers }) => headers.range)).toBe(true);
		expect(await readSaved(manifest, "/img/by-script.png")).toEqual(PNG_BYTES);

		const page = await browser.context.newPage();
		const problems: string[] = [];
		page.on("console", (message) => problems.push(message.text()));
		page.on("requestfailed", (request) => problems.push(`failed: ${request.url()}`));
		await page.goto(pathToFileURL(homePath!).href);
		const shown = await page.evaluate(() => {
			const getHref = (id: string): string => (document.getElementById(id) as HTMLAnchorElement).href;
			const styled = document.getElementById("styled")!;
			return {
				title: document.title,
				said: document.body.dataset.said,
				color: getComputedStyle(styled).color,
				content: getComputedStyle(styled, "::before").content,
				picture: (document.getElementById("picture") as HTMLImageElement).naturalWidth,
				online: getHref("online"),
				built: getHref("built").endsWith("/built.html"),
			};
		});
		// A script's own address for a picture isn't changed. On the disk it leads nowhere.
		expect(problems.filter((text) => !/by-script|ERR_FILE_NOT_FOUND|film\.mp4/.test(text))).toEqual([]);
		expect(shown).toEqual({
			title: "Главная",
			said: "Да",
			color: "rgb(1, 2, 3)",
			content: '"Да"',
			picture: 1,
			online: site.getUrl("/gone.html"),
			built: true,
		});
		expect(await page.frames()[1].evaluate(() => document.images[0].naturalWidth)).toBe(1);
		await page.click("#next");
		await page.waitForURL("**/about.html");
		expect(await page.title()).toBe("About");
		await page.close();
	});

	it("saves the sample site, tells what isn't in it, and asks for each file once", async () => {
		addSamplePages(site);
		const events: CrawlEvent[] = [];
		const onEvent = (event: CrawlEvent): void => void events.push(event);
		const { manifest, manifestPath } = await runMirror(site.getUrl("/"), folder, {}, { onEvent });

		expect(JSON.parse(await readFile(manifestPath, "utf8"))).toEqual(JSON.parse(JSON.stringify(manifest)));
		expect((await listFiles(folder)).sort()).toEqual(
			[...manifest.entries.map(({ relPath }) => relPath), "mirror.json"].sort(),
		);
		expect(manifest.summary).toMatchObject({ pages: 13, assets: 13, errors: 4, blocked: 0, skipped: 2 });
		expect(findPath(manifest, site.getUrl("/moved"))).toMatch(/\/about\.html$/);
		expect(findPath(manifest, site.getUrl("/refresh.html"))).toMatch(/\/late\.html$/);
		expect(findReason(manifest, site.getUrl("/img/missing.png"))).toBe("HTTP 404");
		expect(findReason(manifest, site.getUrl("/private/secret.html"))).toBe("robots.txt");
		expect(findReason(manifest, site.getOtherSiteUrl("/other.html"))).toBe("external");
		expect(site.getRequests("/private/secret.html")).toEqual([]);
		// Chrome's own copy did.
		expect(site.getRequests("/img/logo.png")).toHaveLength(1);

		expect(events.filter(({ type }) => type === "phase")).toMatchObject([
			{ phase: "starting" },
			{ phase: "crawling" },
			{ phase: "writing" },
		]);
		const results = events.filter((event) => event.type === "result");
		expect(results.find(({ url }) => url === site.getUrl("/about.html"))).toMatchObject({ status: "ok", kind: "page" });
		expect(results.find(({ url }) => url === site.getUrl("/moved"))).toMatchObject({ status: "redirect" });
		expect(events.filter(({ type }) => type === "progress").at(-1)).toMatchObject({
			found: 34,
			finished: 34,
			broken: 4,
			pagesRead: 13,
		});
	});

	it("follows the rules for what a page only links to, and takes what it uses from anywhere", async () => {
		site.add("/robots.txt", { type: "text/plain", body: "User-agent: *\nDisallow: /no/" });
		site.add(
			"/docs/",
			makePage(
				"Docs",
				`<a href="/no/linked.pdf">a</a> <a href="${site.getOtherSiteUrl("/setup.exe")}">b</a> <a href="/outside.pdf">c</a>
				<a href="wiki/Node.js">d</a> <a href="deep.html">e</a> <img src="/no/used.png">
				<img src="${site.getOtherSiteUrl("/cdn.png")}"> <iframe src="frame.html"></iframe>`,
			),
		);
		site.add("/docs/wiki/Node.js", makePage("Node.js", '<a href="/docs/past.html">Past</a>'));
		site.add("/docs/deep.html", makePage("Deep", '<iframe src="last-frame.html"></iframe>'));
		site.add("/docs/frame.html", makePage("Frame", ""));
		site.add("/docs/last-frame.html", makePage("Last frame", ""));
		site.add("/no/used.png", PNG);
		site.add("/cdn.png", PNG);
		for (const path of ["/no/linked.pdf", "/setup.exe", "/outside.pdf"]) site.add(path, { type: "x/y", body: "x" });

		const { manifest } = await runMirror(site.getUrl("/docs/"), folder, { depth: 1, noParent: true });

		expect(findReason(manifest, site.getUrl("/no/linked.pdf"))).toBe("no-parent");
		expect(findReason(manifest, site.getUrl("/outside.pdf"))).toBe("no-parent");
		expect(findReason(manifest, site.getOtherSiteUrl("/setup.exe"))).toBe("external");
		expect(findReason(manifest, site.getUrl("/docs/past.html"))).toBe("depth");
		expect(manifest.entries.map(({ url, kind, depth }) => `${new URL(url).pathname} ${kind} ${depth}`)).toEqual([
			"/docs/ page 0",
			"/docs/deep.html page 1",
			"/docs/frame.html page 0",
			"/docs/last-frame.html page 1",
			"/docs/wiki/Node.js page 1",
			"/no/used.png asset 0",
			"/cdn.png asset 0",
		]);

		const other = await runMirror(site.getUrl("/docs/"), join(folder, "2"), { depth: 0 });
		expect(findReason(other.manifest, site.getUrl("/no/linked.pdf"))).toBe("robots.txt");
		expect(site.getRequests("/no/linked.pdf")).toEqual([]);
	});

	it("saves a page as the site sent it when Chrome can't show all of it", async () => {
		site.add("/", makePage("Home", '<a href="/cut.html">Cut</a> <a href="/file?id=1">File</a>'));
		site.add(
			"/cut.html",
			`<title>Cut</title><img src="/a.png"><script>location.href = "/data.zip"</script>${" ".repeat(70_000)}<p>The end`,
		);
		site.add("/a.png", PNG);
		site.add("/data.zip", { type: "application/zip", body: Buffer.alloc(100), bodyDelayMs: 100 });
		site.add("/file", { type: "application/pdf", body: "%PDF", headers: { "content-disposition": "attachment" } });

		const { manifest } = await runMirror(site.getUrl("/"), folder);

		const cut = manifest.entries.find(({ url }) => url === site.getUrl("/cut.html"));
		expect(cut?.note).toMatch(/as the site sent it.*starts a download/);
		expect(String(await readSaved(manifest, "/cut.html"))).toMatch(/src="a\.png".*<p>The end$/s);
		expect(await readSaved(manifest, "/a.png")).toEqual(PNG_BYTES);
		expect(String(await readSaved(manifest, "/file?id=1"))).toBe("%PDF");
	});

	it("saves a page that is sent as a download as a page, also from where a link to it leads", async () => {
		const headers = { "content-disposition": "attachment" };
		site.add("/", makePage("Home", '<a href="/moved">Moved</a> <a href="/sent">Sent</a>'));
		site.add("/moved", { redirectTo: "/real.html" });
		for (const path of ["/real.html", "/sent"]) site.add(path, { body: "<title>Sent</title>", headers });

		const { manifest } = await runMirror(site.getUrl("/"), folder);

		const note = expect.stringMatching(/as the site sent it.*a download/) as string;
		expect(manifest.entries.slice(1)).toMatchObject([
			{ url: site.getUrl("/real.html"), kind: "page", note, redirectedFrom: [site.getUrl("/moved")] },
			{ url: site.getUrl("/sent"), kind: "page", note },
		]);
	});

	it("holds every rule for where a link leads too, and asks for nothing that robots.txt doesn't allow", async () => {
		const redirects = {
			"/1.pdf": "/no/1.pdf",
			"/2.pdf": "/hop",
			"/hop": "/no/2.pdf",
			"/3.pdf": "/setup.exe",
			"/4.pdf": "/other/4.pdf",
			"/5.pdf": site.getOtherSiteUrl("/stored.pdf"),
			"/cut.html": "/no/page.html",
			"/used.png": "/no/used.png",
			"/ad.png": "/other/ad.png",
		};
		for (const [path, redirectTo] of Object.entries(redirects)) site.add(path, { redirectTo });
		const links = [1, 2, 3, 4, 5].map((name) => `<a href="/${name}.pdf">${name}</a>`).join("");
		site.add("/", makePage("Home", `${links}<a href="/cut.html">Cut</a><img src="/used.png"><img src="/ad.png">`));
		site.add("/robots.txt", { type: "text/plain", body: "User-agent: *\nDisallow: /no/" });
		for (const path of ["/no/1.pdf", "/no/2.pdf", "/setup.exe", "/other/4.pdf", "/stored.pdf"])
			site.add(path, { type: "x/y", body: "x" });
		site.add("/no/page.html", { body: "<p>", headers: { "content-disposition": "attachment" } });
		for (const path of ["/no/used.png", "/other/ad.png"]) site.add(path, PNG);

		const { manifest } = await runMirror(site.getUrl("/"), folder, { reject: ["exe"], exclude: ["*/other/*"] });

		const reasons = ["/1.pdf", "/2.pdf", "/3.pdf", "/4.pdf", "/cut.html", "/ad.png"].map((path) =>
			findReason(manifest, site.getUrl(path)),
		);
		expect(reasons).toEqual(["robots.txt", "robots.txt", "file-type", "excluded", "robots.txt", "excluded"]);
		// A storage service's file is still the site's, and what a page uses isn't held back by robots.txt.
		expect(manifest.entries.slice(1).map(({ url }) => new URL(url).pathname)).toEqual(["/no/used.png", "/stored.pdf"]);
		expect(site.getRequests("/no/1.pdf")).toEqual([]);
		expect(site.getRequests("/no/2.pdf")).toEqual([]);
	});

	it("doesn't ask again for a file it has from a redirect", async () => {
		site.add("/", makePage("Home", '<script src="/old.js"></script><a href="/b.html">B</a>'));
		site.add("/b.html", makePage("B", '<script src="/new.js"></script>'));
		site.add("/old.js", { redirectTo: "/new.js" });
		site.add("/new.js", { type: "text/javascript", body: "1" });
		const { manifest } = await runMirror(site.getUrl("/"), folder);
		expect(manifest.summary).toMatchObject({ pages: 2, assets: 1 });
		// Chrome asks at most twice, and this program once.
		const requests = site.getRequests("/new.js").filter(({ headers }) => headers["sec-fetch-dest"] === undefined);
		expect(requests).toHaveLength(1);
	});

	it("keeps XHTML as XHTML", async () => {
		site.add("/", {
			type: "application/xhtml+xml",
			body: `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Café</title></head><body><div id="a"/>
				<script>if (1 &lt; 2) document.body.className = "ran";</script><a href="/b.html">B</a></body></html>`,
		});
		site.add("/b.html", makePage("B", ""));

		const { homePath } = await runMirror(site.getUrl("/"), folder);

		expect(homePath).toMatch(/index\.xhtml$/);
		const page = await browser.context.newPage();
		await page.goto(pathToFileURL(homePath!).href);
		expect(
			await page.evaluate(() => [document.contentType, document.title, document.body.className, document.links.length]),
		).toEqual(["application/xhtml+xml", "Café", "ran", 1]);
		await page.close();
	});

	it("writes nothing about the login into the copy", async () => {
		const refusal = { status: 401, headers: { "www-authenticate": 'Basic realm="x"' } };
		site.add("/", ({ headers }) => (headers.authorization ? makePage("In", '<img src="/a.png">') : refusal));
		site.add("/a.png", ({ headers }) => (headers.authorization ? PNG : refusal));
		const startUrl = site.getUrl("/").replace("://", "://someone:open%20sesame@");

		const { manifest } = await runMirror(startUrl, folder, {
			headers: { "X-Key": "key-value" },
			cookies: [{ name: "session", value: "cookie-value" }],
			userAgent: "agent-value",
		});

		expect(manifest.summary).toMatchObject({ pages: 1, assets: 1, errors: 0 });
		for (const file of await listFiles(folder)) {
			const text = await readFile(join(folder, file), "latin1");
			expect(text).not.toMatch(/someone|sesame|key-value|cookie-value|agent-value/);
		}
		const lines = Object.values(LOGGER).flatMap((log) => log.mock.calls.flat());
		expect(lines.join("\n")).not.toContain("sesame");
	});
});

describe("a mirror's limits", () => {
	it("leave out what is too large, and say so", async () => {
		site.add(
			"/",
			makePage("Home", '<a href="/big.zip">Big</a> <a href="/stream.bin">Stream</a> <a href="/ok.zip">OK</a>'),
		);
		site.add("/big.zip", { type: "application/zip", body: Buffer.alloc(3000) });
		site.add("/stream.bin", { type: "x/y", body: Buffer.alloc(3000), hasNoLength: true });
		site.add("/ok.zip", { type: "application/zip", body: Buffer.alloc(1000) });

		const { manifest } = await runMirror(site.getUrl("/"), folder, { maxFileBytes: 2000 });

		expect(findReason(manifest, site.getUrl("/big.zip"))).toBe("max-size");
		expect(findReason(manifest, site.getUrl("/stream.bin"))).toBe("max-size");
		expect(findPath(manifest, site.getUrl("/ok.zip"))).toBeDefined();
		expect(manifest.summary.truncated).toBe(false);
	});

	it("say so of each file that a page loaded by itself too", async () => {
		const names = ["a", "b", "c", "d"];
		site.add("/", makePage("Home", names.map((name) => `<img src="/${name}.png">`).join("")));
		for (const name of names) site.add(`/${name}.png`, { type: "image/png", body: Buffer.alloc(300, PNG_BYTES) });
		const { manifest } = await runMirror(site.getUrl("/"), folder, { maxTotalBytes: 700 });
		// There is no room for the page either, so nothing else tells about its files.
		expect(manifest.skipped).toHaveLength(3);
		expect(new Set(manifest.skipped.map(({ reason }) => reason))).toEqual(new Set(["max-total-size"]));
	});

	it("end the mirror at its whole size and number of addresses, with a copy that works", async () => {
		site.add("/", makePage("Home", '<a href="/1.html">1</a>'));
		for (let i = 1; i <= 9; i++) site.add(`/${i}.html`, makePage(`Page ${i}`, `<a href="/${i + 1}.html">Next</a>`));

		const bySize = await runMirror(site.getUrl("/"), join(folder, "size"), { maxTotalBytes: 500, depth: null });
		expect(bySize.manifest).toMatchObject({ state: "finished", summary: { truncated: true } });
		expect(bySize.manifest.summary.pages).toBeLessThan(5);
		expect(bySize.manifest.skipped).toEqual([expect.objectContaining({ reason: "max-total-size" })]);

		const byCount = await runMirror(site.getUrl("/"), join(folder, "count"), { maxUrls: 3, depth: null });
		expect(byCount.manifest).toMatchObject({ state: "finished", summary: { pages: 3, truncated: true } });
		expect(byCount.manifest.skipped).toEqual([{ url: site.getUrl("/3.html"), reason: "max-urls" }]);
		const last = await readFile(join(folder, "count", findPath(byCount.manifest, site.getUrl("/2.html"))!), "utf8");
		expect(last).toContain(`href="${site.getUrl("/3.html")}"`);
	});
});

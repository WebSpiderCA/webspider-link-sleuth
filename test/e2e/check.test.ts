import type { CheckOutcome } from "../../src/lib/checkProcessor";
import type { MailResolver } from "../../src/lib/mailChecker";
import type { CheckOptions, CrawlEvent } from "../../src/types/crawl";
import type { CheckReport, UrlRecord } from "../../src/types/report";
import type { SiteCertificate } from "../fixtures/certificates";
import type { FixtureSite } from "../fixtures/fixtureSite";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BrowserClient } from "../../src/lib/browserClient";
import { CheckProcessor } from "../../src/lib/checkProcessor";
import { makeTestAuthority } from "../fixtures/certificates";
import { makeCheckOptions } from "../fixtures/checkOptions";
import { startFixtureSite } from "../fixtures/fixtureSite";
import { listFiles, runMirror } from "../fixtures/mirrorRun";
import { addSamplePages, makePage } from "../fixtures/sampleSite";

/** The certificates that this computer trusts. */
const trusted = vi.hoisted(() => ({ certs: [] as string[] }));
vi.mock("node:tls", async (importOriginal) => ({
	...(await importOriginal<object>()),
	getCACertificates: () => trusted.certs,
}));

const LARGE_BYTES = 20_000_000;
/** For what never answers. Several Chromes start side by side here, so a good page can take seconds on a busy computer. */
const SHORT_TIMEOUT_MS = 8000;

/** One check of a site of its own, so that several can run side by side. */
type TestCheck = CheckOutcome & {
	site: FixtureSite;
	events: CrawlEvent[];
	log: string[];
	/** Get the record of a path. */
	get: (path: string) => UrlRecord | undefined;
};

type TestExtras = {
	options?: Partial<CheckOptions>;
	/** What comes before the start address's path, such as a login. */
	startPath?: string;
	login?: string;
	mailResolver?: MailResolver;
	/** Makes it an https site. */
	certificate?: SiteCertificate;
	signal?: AbortSignal;
	onEvent?: (event: CrawlEvent) => void;
};

let folder: string;
const sites: FixtureSite[] = [];

beforeAll(() => {
	folder = mkdtempSync(join(tmpdir(), "webspider-test-"));
});

afterAll(async () => {
	for (const site of sites) await site.close();
	rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
});

/** Check a site made of these pages, from its home page. */
async function check(addPages: (site: FixtureSite) => void, extras: TestExtras = {}): Promise<TestCheck> {
	const site = await startFixtureSite(extras.certificate);
	sites.push(site);
	addPages(site);
	const { options = {}, login = "", mailResolver, signal, onEvent } = extras;
	const startUrl = site.getUrl(extras.startPath ?? "/").replace("://", `://${login}`);
	const events: CrawlEvent[] = [];
	const log: string[] = [];
	const add = (message: string): void => void log.push(message);
	const settings = makeCheckOptions(startUrl, mkdtempSync(join(folder, "check-")), options);
	const outcome = await new CheckProcessor({ info: add, debug: add, warn: add, error: add }, settings, {
		mailResolver,
		signal,
		onEvent: (event) => {
			events.push(event);
			onEvent?.(event);
		},
	}).runCheckAction();
	const get = (path: string): UrlRecord | undefined =>
		outcome.report.urls.find(({ url }) => url === site.getUrl(path) || url === path);
	return { ...outcome, site, events, log, get };
}

/** Make a page with these links. */
function makeLinks(...paths: string[]): string {
	return makePage("Links", paths.map((path) => `<a href="${path}">${path}</a>`).join(" "));
}

/** Describe each address in one line: status, kind, code, clicks, whether it was read, and its path. */
function describeUrls({ report, site }: TestCheck): string[] {
	const toPath = (url: string): string => url.replace(site.getUrl(""), "").replace(site.getOtherSiteUrl(""), "other:");
	return report.urls
		.map((record) => {
			const { status, kind, httpStatus, depth, crawl, url, finalUrl, referrerCount } = record;
			const parts = [status, kind, httpStatus ?? "-", depth, crawl ?? "-", referrerCount, toPath(url)];
			return parts.join(" ") + (finalUrl ? ` > ${toPath(finalUrl)}` : "");
		})
		.sort();
}

/** Get the address and status of each record with a status. */
function getPaths({ report, site }: TestCheck, status: UrlRecord["status"]): string[] {
	return report.urls.filter((record) => record.status === status).map(({ url }) => url.replace(site.getUrl(""), ""));
}

describe.concurrent("a link check", () => {
	it("finds, checks and records every link of the sample site", async () => {
		const run = await check(addSamplePages);
		const { report, site, events } = run;

		expect(describeUrls(run)).toEqual(
			[
				"ok page 200 0 done 7 /",
				"ok page 200 1 done 5 /about.html",
				"ok page 200 1 done 1 /blog/",
				"ok page 200 2 done 2 /blog/post.html",
				"ok page 200 1 done 1 /deep/1.html",
				"ok page 200 2 done 1 /deep/2.html",
				"ok page 200 3 done 1 /deep/3.html",
				"ok page 200 1 done 1 /search?q=one&page=2",
				"ok page 200 1 done 3 /late.html",
				"ok page 200 1 done 1 /frame.html",
				"ok page 200 1 done 1 /from-frame.html",
				"ok page 200 1 done 1 /no-head.html",
				"ok page 200 1 done 1 /old-letters.html",
				"redirect page 200 1 - 1 /moved > /about.html",
				"redirect page 200 1 - 1 /refresh.html > /late.html",
				"skipped page - 1 - 1 /private/secret.html",
				"broken page 404 1 - 1 /missing.html",
				"broken page 500 1 - 1 /error",
				"broken page - 1 - 1 /dropped",
				"broken asset 404 1 - 1 /img/missing.png",
				"ok asset 200 1 - 1 /files/report.pdf",
				"ok asset 200 1 - 1 /files/data.zip",
				"ok asset 200 1 - 1 /files/film.mp4",
				"ok asset 200 1 - 1 /favicon.ico",
				"ok asset 200 1 - 1 /js/late-link.js",
				"ok asset 200 1 - 1 /css/main.css",
				"ok asset 200 2 - 1 /css/more.css",
				"ok asset 200 3 - 1 /img/imported.png",
				"ok asset 200 2 - 1 /img/page-background.png",
				"ok asset 200 1 - 1 /img/style-element.png",
				"ok asset 200 1 - 1 /img/style-attribute.png",
				"ok asset 200 1 - 2 /img/logo.png",
				"ok asset 200 1 - 1 /img/logo,wide.png",
				"ok external 200 1 - 1 other:/other.html",
				"ok mailto - 1 - 1 mailto:someone@example.com",
			].sort(),
		);
		expect(report.brokenAnchors).toEqual([
			{ from: site.getUrl("/"), to: site.getUrl("/"), fragment: "nothing", text: "Nothing" },
			{ from: site.getUrl("/"), to: site.getUrl("/about.html"), fragment: "nobody", text: "No such part" },
		]);
		expect(run.get("/moved")).toMatchObject({
			redirects: [
				{ url: site.getUrl("/moved"), status: 301 },
				{ url: site.getUrl("/moved-again"), status: 302 },
			],
			method: "browser",
		});
		expect(run.get("/dropped")).toMatchObject({ error: "net::ERR_EMPTY_RESPONSE", httpStatus: null });
		expect(run.get("/files/film.mp4")).toMatchObject({ contentType: "video/mp4", size: 50_000, method: "request" });
		expect(run.get("/old-letters.html")).toMatchObject({ title: "Café" });
		expect(run.get("/late.html")?.referrers).toContainEqual({
			from: site.getUrl("/old-letters.html"),
			text: "Déjà vu",
			tag: "a",
		});
		expect(report).toMatchObject({
			startUrls: [site.getUrl("/")],
			truncated: false,
			stopReason: null,
			stopError: null,
			invalidLinks: [],
			ignoredSchemes: {},
			options: { browser: "Test browser", headed: false, depth: null },
			summary: { total: 35, pagesCrawled: 13, isPartial: false },
		});
		expect(report.finishedAt > report.startedAt).toBe(true);

		// Another site's page is asked for once, and its links aren't followed.
		const others = site.getRequests().filter(({ host }) => host === "localhost");
		expect(others.map(({ method, path }) => `${method} ${path}`)).toEqual(["HEAD /other.html"]);
		expect(site.getRequests()[0].path).toBe("/robots.txt");

		const phases = events.flatMap((event) => (event.type === "phase" ? [event.phase] : []));
		expect(phases).toEqual(["starting", "crawling", "writing"]);
		const counts = events.filter((event) => event.type === "progress");
		expect(counts.at(-1)).toMatchObject({ found: 35, finished: 35, broken: 4, blocked: 0, pagesRead: 13 });
		expect(events.filter((event) => event.type === "result")).toHaveLength(35);
	});

	it("follows its settings: depth, filters, no other sites, no anchors, no pictures", async () => {
		const options = { depth: 1, exclude: ["/blog/*"], noExternal: true, checkAnchors: false, blockMedia: true };
		const run = await check(addSamplePages, { options });
		const { report, get, site } = run;

		expect(get("/deep/2.html")).toMatchObject({ status: "ok", kind: "page", crawl: "past-depth", method: "request" });
		expect(get("/deep/3.html")).toBeUndefined();
		expect(get("/blog/")).toMatchObject({ status: "skipped", reason: "excluded" });
		expect(get(site.getOtherSiteUrl("/other.html"))).toMatchObject({ status: "skipped", reason: "external" });
		expect(report.brokenAnchors).toEqual([]);
		expect(get("/img/logo.png")).toMatchObject({ status: "ok", method: "request" });
		expect(site.getRequests("/img/logo.png").map(({ method }) => method)).toEqual(["HEAD"]);
		expect(site.getRequests().some(({ host }) => host === "localhost")).toBe(false);
	});

	it("stops at the limit of addresses, and says so", async () => {
		const { report, log } = await check(addSamplePages, { options: { maxUrls: 10 } });

		expect(report.urls).toHaveLength(10);
		expect(report).toMatchObject({ truncated: true, stopReason: null, summary: { unchecked: 0, isPartial: true } });
		expect(log.filter((line) => line.includes("--max-urls"))).toHaveLength(1);
	});

	it("reports what it found so far when it is cancelled", async () => {
		const controller = new AbortController();
		const startedAt = performance.now();
		const run = await check(
			(site) => {
				site.add("/", makeLinks("/a", "/b", "/hangs", site.getOtherSiteUrl("/hangs")));
				site.add("/a", makeLinks("/c"));
				site.add("/b", makePage("B", ""));
				site.add("/hangs", { delayMs: 120_000 });
			},
			{
				options: { timeoutMs: 60_000 },
				signal: controller.signal,
				onEvent: (event) => {
					if (event.type === "result" && event.url.endsWith("/b")) controller.abort(new Error("cancelled"));
				},
			},
		);

		expect(run.report).toMatchObject({ stopReason: "cancelled", stopError: null, summary: { isPartial: true } });
		expect(getPaths(run, "broken")).toEqual([]);
		expect(run.get("/hangs")).toMatchObject({ status: "unchecked", error: null });
		expect(run.get("/")).toMatchObject({ status: "ok" });
		expect(run.events.at(-1)).toEqual({ type: "phase", phase: "writing" });
		expect(JSON.parse(readFileSync(run.files.json, "utf8")) as CheckReport).toMatchObject({ stopReason: "cancelled" });
		expect(performance.now() - startedAt).toBeLessThan(40_000);
	});

	it("tells links that work, are broken, and are blocked apart, without downloading them", async () => {
		const run = await check(
			(site) => {
				const paths = [
					"head-404",
					"large",
					"gone",
					"login",
					"forbidden",
					"test",
					"busy",
					"always-busy",
					"shaky",
					"late-head",
				];
				let busyCount = 0;
				let shakyCount = 0;
				site.add("/", makeLinks(...paths.map((path) => site.getOtherSiteUrl(`/${path}`))));
				site.add("/head-404", { body: "Fine", headStatus: 404 });
				site.add("/large", { body: Buffer.alloc(LARGE_BYTES), type: "application/zip", headStatus: 405 });
				site.add("/gone", { status: 410 });
				site.add("/login", { status: 401 });
				site.add("/forbidden", { status: 403 });
				site.add("/test", { status: 503, headers: { "cf-mitigated": "challenge" } });
				site.add("/busy", () => (busyCount++ === 0 ? { status: 429, headers: { "retry-after": "1" } } : "Fine"));
				site.add("/always-busy", { status: 429, headers: { "retry-after": "600" } });
				site.add("/shaky", ({ method }) => (method === "HEAD" || shakyCount++ === 0 ? { drop: "before" } : "Fine"));
				site.add("/late-head", ({ method }) => (method === "HEAD" ? { delayMs: 60_000 } : "Fine"));
			},
			{ options: { timeoutMs: SHORT_TIMEOUT_MS } },
		);
		const toName = (url: string): string => url.slice(url.lastIndexOf("/") + 1);
		const getNames = (status: UrlRecord["status"]): string[] =>
			getPaths(run, status).map(toName).filter(Boolean).sort();

		expect(run.get("/")).toMatchObject({ status: "ok", crawl: "done" });
		expect(getNames("ok")).toEqual(["busy", "head-404", "large", "late-head", "shaky"]);
		expect(getNames("broken")).toEqual(["gone"]);
		expect(getNames("blocked")).toEqual(["always-busy", "forbidden", "login", "test"]);
		expect(run.report.summary).toMatchObject({ broken: 1, blocked: 4, isPartial: false });
		expect(run.get(run.site.getOtherSiteUrl("/large"))).toMatchObject({ size: LARGE_BYTES });
		expect(run.site.getRequests("/test").map(({ method }) => method)).toEqual(["HEAD"]);
		expect(run.site.getRequests("/always-busy")).toHaveLength(1);
	});

	it("loses no link or missing part to a redirect, a missing type or a server that refuses HEAD", async () => {
		const run = await check(
			(site) => {
				const styles = `<a href="/theme.css">Theme</a><link rel="stylesheet" href="/theme.css">`;
				const untyped = `<a href="/odd">Odd</a><link rel="stylesheet" href="/odd">`;
				site.add("/", makePage("Home", `<a href="/1">1</a><a href="/new">New</a>${styles}${untyped}`));
				site.add("/theme.css", { body: "a { background: url(/a.png) }", type: "text/css", headStatus: 405 });
				site.add("/odd", { body: "a { background: url(/b.png) }", type: "" });
				site.add("/a.png", { body: "png", type: "image/png" });
				site.add("/b.png", { status: 404 });
				site.add("/new", makePage("New", `<i id="there"></i>`));
				site.add("/1", makeLinks("/old#there", "/old#gone", "/part#gone", "/to-private"));
				site.add("/old", { redirectTo: "/new" });
				site.add("/part", { redirectTo: "/new#there" });
				site.add("/to-private", { redirectTo: "/private" });
				site.add("/private", makePage("Private", ""));
				site.add("/robots.txt", { body: "User-agent: *\nDisallow: /private", type: "text/plain" });
			},
			{ options: { depth: 1 } },
		);

		expect(run.get("/a.png")).toMatchObject({ status: "ok", referrers: [{ tag: "css" }] });
		expect(run.get("/b.png")).toMatchObject({ status: "broken", referrers: [{ tag: "css" }] });
		expect(run.report.brokenAnchors).toMatchObject([{ to: run.site.getUrl("/old"), fragment: "gone" }]);
		expect(run.get("/private")).toMatchObject({ status: "skipped", reason: "robots.txt" });
	});

	it("logs in where the start address says, and shows the login nowhere", async () => {
		const run = await check(
			(site) => {
				const guard =
					(answer: string) =>
					({ headers }: { headers: { authorization?: string } }) =>
						headers.authorization === `Basic ${btoa("me:open sesame")}`
							? answer
							: { status: 401, headers: { "www-authenticate": 'Basic realm="x"' } };
				const other = site.getOtherSiteUrl("/file.txt");
				site.add(
					"/",
					guard(makePage("In", `<a href="/next">Next</a><a href="/file.txt">F</a><a href="${other}">O</a>`)),
				);
				site.add("/next", guard(makePage("Next", "")));
				site.add("/file.txt", guard("Text"));
			},
			{ login: "me:open%20sesame@" },
		);

		expect(getPaths(run, "ok")).toEqual(["/", "/file.txt", "/next"]);
		expect(getPaths(run, "blocked")).toEqual([run.site.getOtherSiteUrl("/file.txt")]);
		expect(run.site.getRequests().filter(({ host, headers }) => host === "localhost" && headers.authorization)).toEqual(
			[],
		);
		for (const file of [run.files.json, run.files.html, run.files.csv]) {
			expect(readFileSync(file, "utf8")).not.toContain("sesame");
		}
		expect(run.log.join("\n")).not.toContain("sesame");
	});

	it("sends the user's headers, cookies and name with every request to the site", async () => {
		const run = await check(
			(site) => {
				site.add("/", makePage("Home", `<a href="/a.txt">A</a><a href="${site.getOtherSiteUrl("/b.txt")}">B</a>`));
				site.add("/a.txt", { body: "A", type: "text/plain" });
				site.add("/b.txt", { body: "B", type: "text/plain" });
			},
			{
				options: { headers: { "X-Key": "key-value" }, cookies: [{ name: "c", value: "cookie-value" }], lang: "fr-CA" },
			},
		);
		// Chrome asks for the icon by itself. When the page closes just then, that request goes without the header.
		const own = run.site.getRequests().filter(({ host, path }) => host === "127.0.0.1" && path !== "/favicon.ico");
		const [other] = run.site.getRequests("/b.txt");

		expect(own.map(({ path }) => path)).toEqual(expect.arrayContaining(["/robots.txt", "/", "/a.txt"]));
		for (const { path, headers } of own) {
			expect(headers, path).toMatchObject({ "x-key": "key-value", cookie: "c=cookie-value" });
			expect(headers["user-agent"]).toContain("WebSpiderLinkSleuth/");
			expect(headers["accept-language"]).toContain("fr-CA");
		}
		expect(other.headers).not.toHaveProperty("x-key");
		expect(other.headers).not.toHaveProperty("cookie");
		expect(readFileSync(run.files.json, "utf8")).not.toMatch(/key-value|cookie-value/);
	});

	it("keeps to the site's crawl delay, for pages and files alike", async () => {
		const run = await check((site) => {
			site.add("/robots.txt", { type: "text/plain", body: "User-agent: *\nCrawl-delay: 0.7" });
			site.add("/", makeLinks("/a", "/b.txt", "/c.txt"));
			site.add("/a", makePage("A", ""));
			site.add("/b.txt", { body: "B", type: "text/plain" });
			site.add("/c.txt", { body: "C", type: "text/plain" });
		});
		const times = run.site
			.getRequests()
			.filter(({ path }) => path !== "/robots.txt" && path !== "/favicon.ico")
			.map(({ at }) => at);

		expect(times).toHaveLength(4);
		// A little less, for the way from here to the site: Chrome's requests take longer than the others.
		for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThan(600);
		expect(run.log.filter((line) => line.includes("Crawl-delay"))).toHaveLength(1);
	});

	it("shows a robots.txt that can't be read instead of leaving pages out", async () => {
		const run = await check((site) => {
			site.add("/robots.txt", { status: 503 });
			site.add("/", makePage("Home", `<a href="/a">A</a><img src="/b.png">`));
		});

		expect(run.get("/")).toMatchObject({ status: "ok", crawl: "done" });
		expect(run.get("/a")).toMatchObject({ status: "skipped", reason: "robots-unreachable" });
		expect(run.get("/a")?.error).toContain("HTTP 503");
		expect(run.report.summary.isPartial).toBe(true);
	});

	it("doesn't call the pages of a site broken that only gives no answer for its robots.txt", async () => {
		const run = await check((site) => {
			site.add("/robots.txt", { drop: "before" });
			site.add("/", makeLinks("/a"));
			site.add("/a", makePage("A", ""));
		});

		expect(run.get("/a")).toMatchObject({ status: "skipped", reason: "robots-unreachable" });
		expect(run.report.summary).toMatchObject({ broken: 0, isPartial: true });
	});

	it("tells what is missing of pages that can't be read whole, and doesn't call them broken", async () => {
		const run = await check(
			(site) => {
				const start = `<a href="/before">Before</a><script>location.href = "/file.zip";</script>`;
				const busy = "<script>addEventListener('load', () => setTimeout(() => { while (true); }, 50));</script>";
				site.add("/", makeLinks("/download", "/busy", "/advert", "/download#later", "/lost"));
				site.add("/download", makePage("Download", `${start}<p>${"x".repeat(5000)}</p><i id="later"></i>`));
				site.add("/file.zip", { body: "zip", type: "application/zip" });
				site.add("/before", makePage("Before", ""));
				site.add("/busy", makePage("Busy", busy));
				site.add("/advert", makePage("Advert", `<iframe src="${site.getOtherSiteUrl("/ad")}"></iframe>`));
				site.add("/ad", makePage("Ad", `<a href="/from-ad">Buy</a>`));
				site.add("/lost", makePage("Lost", "<script>location.href = 'http://127.0.0.1:1/';</script>"));
			},
			{ options: { timeoutMs: SHORT_TIMEOUT_MS } },
		);

		expect(run.get("/download")).toMatchObject({ status: "ok", crawl: "partial", title: "Download" });
		expect(run.get("/before")).toMatchObject({ status: "ok" });
		expect(run.report.brokenAnchors).toEqual([]);
		expect(run.get("/busy")).toMatchObject({ status: "ok", httpStatus: 200, crawl: "failed" });
		expect(run.get("/busy")?.crawlError).toContain("too busy");
		// What another site shows in a frame isn't this site's.
		expect(run.get("/advert")).toMatchObject({ crawl: "done" });
		expect(run.get(run.site.getOtherSiteUrl("/ad"))).toMatchObject({ status: "ok", kind: "external" });
		expect(run.report.urls.some(({ url }) => url.endsWith("/from-ad"))).toBe(false);
		expect(run.get("/lost")).toMatchObject({ status: "broken", error: expect.stringContaining("didn't open") });
	});

	it("leaves pages out of the sitemap that ask for it, by a tag, a header or their main address", async () => {
		const run = await check((site) => {
			site.add("/", makeLinks("/tag", "/header", "/copy", "/plain"));
			site.add("/tag", makePage("Tag", "", '<meta name="robots" content="noindex">'));
			site.add("/header", { body: makePage("Header", ""), headers: { "X-Robots-Tag": "none" } });
			site.add("/copy", makePage("Copy", "", '<link rel="canonical" href="/plain">'));
			site.add("/plain", makePage("Plain", "", '<link rel="canonical" href="/plain#top">'));
		});

		expect(run.report.sitemap.map(({ url }) => url)).toEqual([run.site.getUrl("/"), run.site.getUrl("/plain")]);
		expect(run.get("/copy")).toMatchObject({ canonicalUrl: run.site.getUrl("/plain"), noindex: false });
	});

	it("waits for the lookups of mail links before it writes the report", async () => {
		const mailResolver: MailResolver = {
			resolveMx: async (domain) => {
				await new Promise((resolve) => setTimeout(resolve, 2500));
				if (domain === "good.test") return [{ priority: 10, exchange: "mx.good.test" }];
				throw Object.assign(new Error("queryMx ENOTFOUND"), { code: "ENOTFOUND" });
			},
			resolve4: async () => [],
			resolve6: async () => [],
		};
		const run = await check((site) => site.add("/", makeLinks("mailto:a@good.test", "mailto:a@bad.test")), {
			mailResolver,
			options: { checkMailto: true },
		});

		expect(run.get("mailto:a@good.test")).toMatchObject({ status: "ok", mx: ["10 mx.good.test"] });
		expect(run.get("mailto:a@bad.test")).toMatchObject({ status: "broken", error: "There is no domain bad.test" });
	});
});

describe("a link check whose browser stops", () => {
	it("reports what it found so far, and calls nothing broken for it", async () => {
		const launch = BrowserClient.prototype.launch;
		let closeBrowser = async (): Promise<void> => {};
		const spy = vi.spyOn(BrowserClient.prototype, "launch").mockImplementation(async function (
			this: BrowserClient,
			options,
		) {
			const session = await launch.call(this, options);
			closeBrowser = async () => session.context.browser()?.close();
			return session;
		});
		const run = await check(
			(site) => {
				site.add("/", makeLinks("/a", "/b"));
				site.add("/a", { delayMs: 120_000 });
				site.add("/b", { delayMs: 120_000 });
			},
			{
				onEvent: (event) => {
					if (event.type === "result" && event.url.endsWith("/")) setTimeout(() => void closeBrowser(), 500);
				},
			},
		);
		spy.mockRestore();

		expect(run.report).toMatchObject({ stopReason: "failed", stopError: "The browser stopped unexpectedly" });
		expect(run.report.summary).toMatchObject({ ok: 1, unchecked: 2, broken: 0, isPartial: true });
	});
});

/**
 * Let Chrome take any certificate until the spy is restored. It would fetch a missing one, but not for an authority made
 * up here. What is still broken then never got as far as the browser.
 */
function acceptCertificates(): { mockRestore: () => void } {
	const launch = BrowserClient.prototype.launch;
	return vi.spyOn(BrowserClient.prototype, "launch").mockImplementation(function (this: BrowserClient, options) {
		return launch.call(this, { ...options, ignoreHttpsErrors: true });
	});
}

describe("a crawl of sites that don't send every certificate", () => {
	it("calls broken only what the browser warns about, for the site itself and for others", async () => {
		const authority = makeTestAuthority();
		trusted.certs.push(authority.rootCert);
		const others = {
			incomplete: await startFixtureSite(authority.makeSite({ issuer: "middle" })),
			ended: await startFixtureSite(authority.makeSite({ endDays: -1 })),
			selfSigned: await startFixtureSite(authority.makeSite({ issuer: "site" })),
			misnamed: await startFixtureSite(authority.makeSite({ host: "elsewhere.test" })),
		};
		sites.push(...Object.values(others));
		for (const other of Object.values(others)) other.add("/", { body: "Fine", type: "text/plain" });
		const otherUrls = Object.values(others).map((other) => other.getOtherSiteUrl("/"));
		const spy = acceptCertificates();
		const run = await check(
			(site) => {
				const files = `<link rel="stylesheet" href="/old.css"><a href="/a.zip">Zip</a><a href="/gone.pdf">Gone</a>`;
				const links = [...otherUrls, others.incomplete.getOtherSiteUrl("/gone")].map((url) => `<a href="${url}">O</a>`);
				site.add("/robots.txt", { body: "User-agent: *\nDisallow: /private", type: "text/plain" });
				site.add("/", makePage("Home", `<a href="/next">Next</a><a href="/private">P</a>${files}${links.join("")}`));
				site.add("/next", makePage("Next", ""));
				site.add("/a.zip", { body: Buffer.alloc(LARGE_BYTES), type: "application/zip" });
				const css = Buffer.from("a { background: url(caf\xe9.png) }", "latin1");
				site.add("/old.css", { body: css, type: "text/css; charset=windows-1252" });
				site.add("/caf%C3%A9.png", { body: "png", type: "image/png" });
			},
			{ certificate: authority.makeSite({ issuer: "middle" }) },
		);
		spy.mockRestore();

		expect(run.get("/next")).toMatchObject({ status: "ok", crawl: "done" });
		expect(run.get("/private")).toMatchObject({ status: "skipped", reason: "robots.txt" });
		expect(run.get("/a.zip")).toMatchObject({ status: "ok", size: LARGE_BYTES, contentType: "application/zip" });
		expect(run.get("/old.css")).toMatchObject({ status: "ok" });
		expect(run.get("/caf%C3%A9.png")).toMatchObject({ status: "ok", referrers: [{ tag: "css" }] });
		expect(run.get("/gone.pdf")).toMatchObject({ status: "broken", httpStatus: 404 });
		// One request each: the browser's GET says it all.
		expect(run.site.getRequests("/gone.pdf")).toHaveLength(1);
		expect(run.get(others.incomplete.getOtherSiteUrl("/gone"))).toMatchObject({ status: "broken", httpStatus: 404 });

		const results = otherUrls.map((url) => run.get(url)).map((record) => [record?.status, record?.error]);
		expect(results).toEqual([
			["ok", null],
			["broken", "certificate has expired"],
			["broken", "self-signed certificate"],
			["broken", expect.stringContaining("does not match certificate's altnames")],
		]);
		for (const other of [others.ended, others.selfSigned, others.misnamed]) expect(other.getRequests()).toEqual([]);
	});

	it("mirrors such a site too, and keeps to its robots.txt", async () => {
		const authority = makeTestAuthority();
		trusted.certs.push(authority.rootCert);
		const site = await startFixtureSite(authority.makeSite({ issuer: "middle" }));
		sites.push(site);
		const video = Buffer.alloc(300_000, "video");
		site.add("/robots.txt", { body: "User-agent: *\nDisallow: /private", type: "text/plain" });
		site.add("/", makeLinks("/next", "/private", "/video.mp4"));
		site.add("/next", makePage("Next", ""));
		site.add("/private", makePage("Private", ""));
		site.add("/video.mp4", { body: video, type: "video/mp4" });
		const target = mkdtempSync(join(folder, "mirror-"));
		const spy = acceptCertificates();
		await runMirror(site.getUrl("/"), target);
		spy.mockRestore();
		const files = await listFiles(target);
		const saved = files.find((path) => path.endsWith("/video.mp4"));

		expect(saved && readFileSync(join(target, saved)).equals(video)).toBe(true);
		expect(files.some((path) => path.includes("next"))).toBe(true);
		expect(site.getRequests("/private")).toEqual([]);
	});
});

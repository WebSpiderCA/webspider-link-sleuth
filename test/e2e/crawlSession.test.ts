import type { CrawlSession } from "../../src/lib/crawlSession";
import type { CrawlOptions } from "../../src/types/crawl";
import type { FixtureAnswer, FixtureSite } from "../fixtures/fixtureSite";
import type { Browser } from "playwright-core";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseCrawlScope } from "../../src/lib/crawlScope";
import { startCrawl } from "../../src/lib/crawlSession";
import { extractPage } from "../../src/lib/pageExtractor";
import { makeTestAuthority } from "../fixtures/certificates";
import { makeCrawlOptions } from "../fixtures/crawlOptions";
import { startFixtureSite } from "../fixtures/fixtureSite";
import { makePage } from "../fixtures/sampleSite";

const TIMEOUT_MS = 20_000;
const LOGGER = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
const BASIC_LOGIN = `Basic ${btoa("me:open sesame")}`;

let site: FixtureSite;
let sessions: CrawlSession[];

beforeEach(async () => {
	vi.clearAllMocks();
	site = await startFixtureSite();
	sessions = [];
});

afterEach(async () => {
	for (const session of sessions) await session.close();
	await site.close();
});

/** Start a crawl of the site, which ends after the test. */
async function start(options: Partial<CrawlOptions> = {}, signal?: AbortSignal): Promise<CrawlSession> {
	const settings = makeCrawlOptions(site.getUrl("/"), options);
	const session = await startCrawl(parseCrawlScope(settings), settings, LOGGER, signal);
	sessions.push(session);
	return session;
}

/** Open a path of the site, and get its title and links. */
async function visit(session: CrawlSession, path: string): Promise<unknown> {
	const { load, ...rest } = await session.visitor.visit(new URL(site.getUrl(path)), async (page) => {
		const { title, links } = await extractPage(page, { timeoutMs: TIMEOUT_MS });
		return [title, ...links.map(({ raw }) => raw)];
	});
	return { status: load?.status ?? null, ...rest };
}

describe("startCrawl", () => {
	it("asks for pages and files as one visitor: name, language, headers, cookies and login", async () => {
		const guard =
			(body: string) =>
			({ headers }: { headers: { authorization?: string } }): FixtureAnswer =>
				headers.authorization === BASIC_LOGIN
					? { body, headers: { "set-cookie": "visit=1; Path=/" } }
					: { status: 401, headers: { "www-authenticate": 'Basic realm="x"' } };
		site.add("/", guard(makePage("In", "<a href='/a'>A</a>")));
		site.add("/file", guard("File"));
		const session = await start({
			startUrls: [site.getUrl("/").replace("://", "://me:open%20sesame@")],
			headers: { "X-Key": "1" },
			cookies: [{ name: "mine", value: "2" }],
			lang: "fr-CA",
		});

		expect(await visit(session, "/")).toMatchObject({ status: 200, content: ["In", "/a"] });
		const file = await session.client.request(new URL(site.getUrl("/file")), { method: "GET" });
		await session.client.request(new URL(site.getOtherSiteUrl("/file")), { method: "GET" });

		expect(file.status).toBe(200);
		const [own, other] = site.getRequests("/file").map(({ headers }) => headers);
		expect(own).toMatchObject({ "x-key": "1", authorization: BASIC_LOGIN, "accept-language": "fr-CA" });
		// What the page set counts too.
		expect(own.cookie?.split("; ").sort()).toEqual(["mine=2", "visit=1"]);
		expect(own["user-agent"]).toBe(site.getRequests("/").at(-1)?.headers["user-agent"]);
		for (const name of ["x-key", "authorization", "cookie"]) expect(other).not.toHaveProperty(name);
	});

	it("keeps one delay for robots.txt, pages and files, and tries a page again", async () => {
		site.add("/robots.txt", { type: "text/plain", body: "User-agent: *\nCrawl-delay: 0.8\nDisallow: /private" });
		let count = 0;
		site.add("/", () => (count++ === 0 ? { status: 429, headers: { "retry-after": "2" } } : makePage("Rested", "")));
		site.add("/file", "File");
		const session = await start();

		expect(await session.visitor.checkRobots(new URL(site.getUrl("/private")))).toMatchObject({ isAllowed: false });
		expect(await visit(session, "/")).toMatchObject({ status: 200, content: ["Rested"] });
		await session.client.request(new URL(site.getUrl("/file")), { method: "HEAD" });

		const times = site
			.getRequests()
			.filter(({ path }) => path !== "/favicon.ico")
			.map(({ at }) => at);
		expect(times).toHaveLength(4);
		const waits = times.slice(1).map((time, i) => time - times[i]);
		// A little less than the delay, the pause, and the one request a second after it: the way to the site varies.
		expect(waits[0]).toBeGreaterThan(700);
		expect(waits[1]).toBeGreaterThan(1900);
		expect(waits[2]).toBeGreaterThan(900);
	});

	it("ends every wait when it is stopped, and everything when it is closed", async () => {
		site.add("/hang", { delayMs: 120_000 });
		const session = await start();
		const url = new URL(site.getUrl("/hang"));
		const waiting = Promise.allSettled([
			session.visitor.visit(url, async () => ""),
			session.client.request(url, { method: "GET" }),
		]);
		setTimeout(() => session.stop(new Error("enough")), 500);

		expect(await waiting).toMatchObject([
			{ status: "rejected", reason: { message: "enough" } },
			{ status: "rejected", reason: { message: "enough" } },
		]);
		expect(session.signal.aborted).toBe(true);
		expect(session.isBrowserRunning()).toBe(true);
		await session.close();
		expect(session.isBrowserRunning()).toBe(false);
	});

	it("ends every wait when it is closed, and asks for nothing more", async () => {
		site.add("/robots.txt", { type: "text/plain", body: "User-agent: *\nCrawl-delay: 60" });
		site.add("/hang", { delayMs: 120_000 });
		const session = await start();
		const url = new URL(site.getUrl("/hang"));
		await session.visitor.checkRobots(url);
		const waiting = Promise.allSettled([
			// On its way.
			session.client.request(new URL(site.getOtherSiteUrl("/hang")), { method: "GET" }),
			// Waiting for the crawl delay.
			session.client.request(url, { method: "GET" }),
			session.visitor.visit(url, async () => ""),
		]);
		await vi.waitFor(() => expect(site.getRequests("/hang")).toHaveLength(1), TIMEOUT_MS);
		await session.close();

		const ended = { status: "rejected", reason: { message: "The crawl has ended." } };
		expect(await waiting).toMatchObject([ended, ended, ended]);
		await expect(session.client.request(url, { method: "GET" })).rejects.toThrow();
		expect(site.getRequests("/hang")).toHaveLength(1);
	});

	it("asks the browser for a robots.txt while its only page is open", async () => {
		site.add("/", makePage("Home", ""));
		const session = await start({ concurrency: 1 });
		const secureSite = await startFixtureSite(makeTestAuthority().makeSite({ issuer: "middle" }));
		const url = new URL(secureSite.getOtherSiteUrl("/"));
		const visit = await session.visitor.visit(new URL(site.getUrl("/")), () => session.visitor.checkRobots(url));
		await secureSite.close();

		// Chrome doesn't know the authority either. With one page for both, this would never end.
		expect(visit).toMatchObject({
			content: { isAllowed: false, error: expect.stringContaining("ERR_CERT_AUTHORITY") },
		});
	});

	it.each([
		["while its page opens", 0],
		["while its page loads", 700],
	])("rejects a visit whose browser goes %s, instead of blaming the page", async (_name, ms) => {
		site.add("/hang", { delayMs: 120_000 });
		site.add("/", makePage("Home", ""));
		const session = await start();
		let browser: Browser | null = null;
		await session.visitor.visit(new URL(site.getUrl("/")), async (page) => {
			browser = page.context().browser();
		});
		const visiting = session.visitor.visit(new URL(site.getUrl("/hang")), async () => "");
		// Not `session.close()`, which cancels the visit.
		setTimeout(() => void browser?.close(), ms);

		await expect(visiting).rejects.toThrow(/closed|ERR_ABORTED/);
		expect(session.isBrowserRunning()).toBe(false);
		expect(session.signal.aborted).toBe(false);
		await expect(session.visitor.checkRobots(new URL(site.getOtherSiteUrl("/")))).rejects.toThrow("robots.txt");
		expect(LOGGER.warn).not.toHaveBeenCalled();
	});
});

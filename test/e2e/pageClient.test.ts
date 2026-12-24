import type { HttpAnswer } from "../../src/lib/httpClient";
import type { BrowserSession } from "../../src/types/browser";
import type { FixtureAnswer, FixtureSite } from "../fixtures/fixtureSite";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { gzipSync } from "node:zlib";

import { readBytes, RequestError } from "../../src/lib/httpClient";
import { PageClient } from "../../src/lib/pageClient";
import { PagePool } from "../../src/lib/pagePool";
import { makeTestAuthority } from "../fixtures/certificates";
import { startFixtureSite } from "../fixtures/fixtureSite";
import { startTestBrowser } from "../fixtures/testBrowser";

const TIMEOUT_MS = 20_000;
const LARGE_BYTES = 50_000_000;

let site: FixtureSite;
let browser: BrowserSession;
let client: PageClient;

beforeAll(async () => {
	site = await startFixtureSite();
	browser = await startTestBrowser({
		headers: { "X-Key": "1" },
		login: { origin: new URL(site.getUrl("/")).origin, username: "me", password: "open sesame" },
		isOwnUrl: (url) => url.hostname === "127.0.0.1",
		blockMedia: true,
	});
	client = new PageClient(new PagePool(browser.context, 4), { isBrowserRunning: browser.isRunning });
});

beforeEach(() => site.clearRequests());

afterAll(async () => {
	await browser.close();
	await site.close();
});

/** Ask for an address in the browser. */
async function ask<T>(url: string, read: (answer: HttpAnswer) => Promise<T>, timeoutMs = TIMEOUT_MS): Promise<T> {
	return client.request({ url: new URL(url), method: "GET", headers: {}, timeoutMs }, read);
}

/** Read a whole body. */
async function readAll({ openBody }: HttpAnswer): Promise<Buffer> {
	return readBytes(openBody(), LARGE_BYTES, TIMEOUT_MS);
}

describe("PageClient", () => {
	it("gives the answer's headers without showing the page or loading what it uses", async () => {
		const html = `<img src="/used.png"><script>fetch("/from-script")</script>`;
		site.add("/", { body: html, headers: { "X-Test": "yes" } });
		const answer = await ask(site.getUrl("/"), async ({ status, headers }) => ({ status, headers }));
		// Anything the page uses would be asked for before a second page is.
		await ask(site.getUrl("/none"), async ({ status }) => expect(status).toBe(404));

		expect(answer).toMatchObject({ status: 200, headers: { "x-test": "yes", "content-type": expect.any(String) } });
		expect(site.getRequests().map(({ path }) => path)).toEqual(["/", "/none"]);
	});

	it("asks as the crawl's pages do: with the user's headers, login and cookies", async () => {
		site.add("/in", ({ headers }): FixtureAnswer =>
			headers.authorization
				? { body: "In", headers: { "Set-Cookie": "seen=1; Path=/" } }
				: { status: 401, headers: { "www-authenticate": 'Basic realm="x"' } },
		);

		expect(await ask(site.getUrl("/in"), async ({ status }) => status)).toBe(200);
		await ask(site.getUrl("/in"), async () => {});
		expect(site.getRequests("/in").at(-1)?.headers).toMatchObject({ "x-key": "1", cookie: "seen=1" });
		await ask(site.getOtherSiteUrl("/in"), async ({ status }) => expect(status).toBe(401));
		expect(site.getRequests("/in").at(-1)?.headers).not.toHaveProperty("x-key");
	});

	it("stops at a redirect, keeps its cookies, and gives its address as Node does", async () => {
		const location = Buffer.from("/café", "utf8").toString("latin1");
		site.add("/r", { redirectTo: location, headers: { "Set-Cookie": "way=1" } });

		expect(await ask(site.getUrl("/r"), async ({ status, headers }) => ({ status, headers }))).toMatchObject({
			status: 302,
			headers: { location },
		});
		expect(site.getRequests()).toHaveLength(1);
		expect(await browser.context.cookies(site.getUrl("/"))).toContainEqual(expect.objectContaining({ name: "way" }));
	});

	it("gives a body byte by byte as the site has it, files to download and pictures included", async () => {
		const css = Buffer.from("a { background: url(\xe9.png) }", "latin1");
		site.add("/old.css", { body: css, type: "text/css" });
		site.add("/a.zip", { body: Buffer.from([0, 255, 1]), type: "application/zip" });
		site.add("/b.png", { body: Buffer.from([9, 8]), type: "image/png" });
		site.add("/packed", { body: gzipSync(css), type: "text/css", headers: { "Content-Encoding": "gzip" } });

		expect(await ask(site.getUrl("/old.css"), readAll)).toEqual(css);
		expect(await ask(site.getUrl("/a.zip"), readAll)).toEqual(Buffer.from([0, 255, 1]));
		expect(await ask(site.getUrl("/b.png"), readAll)).toEqual(Buffer.from([9, 8]));
		expect(await ask(site.getUrl("/packed"), readAll)).toEqual(css);
	});

	it("reads no more of a body than asked", async () => {
		site.add("/large", { body: Buffer.alloc(LARGE_BYTES), type: "application/zip" });
		const length = await ask(site.getUrl("/large"), async ({ openBody }) => {
			return (await readBytes(openBody(), 100, TIMEOUT_MS)).length;
		});

		expect(length).toBe(101);
	});

	it.each([
		["the connection breaks", { drop: "before" as const }, "dropped", "net::ERR_EMPTY_RESPONSE"],
		["nothing comes in time", { delayMs: 120_000 }, "timeout", "Timeout"],
		["the body breaks off", { body: "x".repeat(5000), drop: "middle" as const }, "dropped", "in the middle"],
		["the body stops coming", { body: "x".repeat(5000), bodyDelayMs: 120_000 }, "timeout", "No answer within"],
	])("tells when %s", async (_name, answer, failure, message) => {
		site.add("/bad", answer);
		const err: unknown = await ask(site.getUrl("/bad"), readAll, 1000).catch((error: unknown) => error);

		expect(err).toBeInstanceOf(RequestError);
		expect(err).toMatchObject({ failure, message: expect.stringContaining(message) });
	});

	it("doesn't accept a certificate that Chrome doesn't", async () => {
		const secureSite = await startFixtureSite(makeTestAuthority().makeSite({ issuer: "middle" }));
		secureSite.add("/", "Home");
		const err: unknown = await ask(secureSite.getOtherSiteUrl("/"), readAll).catch((error: unknown) => error);
		await secureSite.close();

		expect(err).toMatchObject({ failure: "unreachable", message: "net::ERR_CERT_AUTHORITY_INVALID" });
	});

	it("gives a failure of the reader's own as it is", async () => {
		site.add("/ok", "Fine");
		const failing = ask(site.getUrl("/ok"), () => Promise.reject(new Error("The disk is full")));

		await expect(failing).rejects.toThrow(/^The disk is full$/);
	});
});

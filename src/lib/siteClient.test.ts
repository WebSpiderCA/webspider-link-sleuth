import type { FixtureSite } from "../../test/fixtures/fixtureSite";
import type { RequestClient } from "./httpClient";
import type { ClientIdentity } from "./siteClient";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Readable } from "node:stream";

import { startFixtureSite } from "../../test/fixtures/fixtureSite";
import { HttpClient, readBytes, RequestError } from "./httpClient";
import { BrowserError } from "./pageClient";
import { RobotsChecker } from "./robotsChecker";
import { SiteAccess } from "./siteAccess";
import { SiteClient } from "./siteClient";
import { SiteDelay } from "./siteDelay";

const OWN_HOST = "127.0.0.1";
const LOGGER = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };

let site: FixtureSite;
let httpClient: HttpClient;
let waits: number[];
/** Stands in for the browser. */
let pageClient: RequestClient;

beforeEach(async () => {
	site = await startFixtureSite();
	httpClient = new HttpClient();
	waits = [];
	pageClient = { request: () => Promise.reject(new Error("The browser isn't needed")) };
	site.add("/ok", { body: "Fine", type: "Text/Plain; charset=utf-8" });
});

afterEach(async () => {
	httpClient.close();
	await site.close();
});

/** Make a client that notes its waits instead of waiting. */
function makeClient(identity: Partial<ClientIdentity> = {}, signal?: AbortSignal): SiteClient {
	let now = 0;
	const wait = async (ms: number): Promise<void> => {
		waits.push(ms);
		now += ms;
	};
	const isOwnUrl = (url: URL): boolean => url.hostname === OWN_HOST;
	const getNow = (): number => now;
	const access = new SiteAccess(new SiteDelay(0, { getNow, sleep: wait }), LOGGER, isOwnUrl, { getNow });
	const who: ClientIdentity = {
		userAgent: "Tester/1.0",
		lang: "fr-CA",
		getOwnHeaders: (url): Record<string, string> => (isOwnUrl(url) ? { "x-own": "1" } : {}),
		getCookies: async () => [],
		...identity,
	};
	return new SiteClient(httpClient, pageClient, access, who, { timeoutMs: 1000, signal, sleep: wait });
}

/** Get what each request to the site was, in a word or two. */
function getRequests(): string[] {
	return site.getRequests().map(({ method, path }) => `${method} ${path}`);
}

describe("SiteClient.request", () => {
	it("describes an answer, and reads its body only when asked", async () => {
		const client = makeClient();
		const url = new URL(site.getUrl("/ok#part"));

		expect(await client.request(url, { method: "GET" })).toMatchObject({
			finalUrl: site.getUrl("/ok"),
			status: 200,
			contentType: "text/plain",
			redirects: [],
			error: null,
			failure: null,
			content: null,
		});
		const read = await client.request(url, {
			method: "GET",
			read: async ({ openBody }) => String(await readBytes(openBody(), 100, 1000)),
		});
		expect(read.content).toBe("Fine");
	});

	it("takes an answer that breaks off for none, but not a failure of the reader's own", async () => {
		site.add("/half", { body: "x".repeat(5000), type: "text/plain", drop: "middle" });
		site.add("/garbled", { body: "not gzip", type: "text/plain", headers: { "content-encoding": "gzip" } });
		const client = makeClient();
		const read: Parameters<typeof client.request<Buffer>>[1]["read"] = ({ openBody }) =>
			readBytes(openBody(), 9999, 1000);

		for (const path of ["/half", "/garbled"]) {
			const answer = await client.request(new URL(site.getUrl(path)), { method: "GET", read });
			expect(answer).toMatchObject({ status: null, failure: "dropped", content: null });
			expect(site.getRequests(path)).toHaveLength(2);
		}
		const saving = client.request(new URL(site.getUrl("/ok")), {
			method: "GET",
			read: () => Promise.reject(Object.assign(new Error("The disk is full"), { code: "ENOSPC" })),
		});
		await expect(saving).rejects.toThrow("The disk is full");
	});

	it("asks as the browser would, with the user's headers and login for their own site only", async () => {
		const login = { origin: new URL(site.getUrl("/")).origin, username: "someone", password: "té:st" };
		const getCookies: ClientIdentity["getCookies"] = async (url) =>
			url.hostname === OWN_HOST
				? [
						{ name: "a", value: "1" },
						{ name: "b", value: "2=3" },
					]
				: [];
		site.add("/leave", { redirectTo: site.getOtherSiteUrl("/ok") });
		await makeClient({ login, getCookies }).request(new URL(site.getUrl("/leave")), { method: "GET" });
		const [own, other] = site.getRequests().map(({ headers }) => headers);

		expect(own).toMatchObject({
			"user-agent": "Tester/1.0",
			"accept-language": "fr-CA",
			cookie: "a=1; b=2=3",
			authorization: `Basic ${Buffer.from("someone:té:st").toString("base64")}`,
			"x-own": "1",
		});
		expect(other).toMatchObject({ "user-agent": "Tester/1.0", "accept-language": "fr-CA" });
		expect(Object.keys(other)).not.toEqual(expect.arrayContaining([expect.stringMatching(/cookie|auth|x-own/)]));
	});

	it("tells whether a redirect names a part of the page, wherever on the way", async () => {
		site.add("/named", { redirectTo: "/plain#x" });
		site.add("/plain", { redirectTo: "/ok" });
		const ask = async (path: string): Promise<boolean> =>
			(await makeClient().request(new URL(site.getUrl(path)), { method: "HEAD" })).hasFragment;

		expect([await ask("/named"), await ask("/plain"), await ask("/plain#own"), await ask("/ok#own")]).toEqual([
			true,
			false,
			false,
			false,
		]);
	});

	it("lists the redirects, and keeps the method", async () => {
		site.add("/r1", { redirectTo: "/r2#x", status: 301 });
		site.add("/r2", { redirectTo: "/ok" });

		expect(await makeClient().request(new URL(site.getUrl("/r1")), { method: "HEAD" })).toMatchObject({
			finalUrl: site.getUrl("/ok"),
			redirects: [
				{ url: site.getUrl("/r1"), status: 301 },
				{ url: site.getUrl("/r2"), status: 302 },
			],
		});
		expect(getRequests()).toEqual(["HEAD /r1", "HEAD /r2", "HEAD /ok"]);
	});

	it("reads an address in UTF-8 in a redirect, as browsers do", async () => {
		site.add("/r", { redirectTo: Buffer.from("/café", "utf8").toString("latin1") });
		site.add("/caf%C3%A9", "Café");

		expect(await makeClient().request(new URL(site.getUrl("/r")), { method: "GET" })).toMatchObject({ status: 200 });
	});

	it("gives up on redirects that never end", async () => {
		site.add("/loop", { redirectTo: "/loop" });

		expect(await makeClient().request(new URL(site.getUrl("/loop")), { method: "GET" })).toMatchObject({
			error: "More than 20 redirects",
		});
		expect(getRequests()).toHaveLength(21);
	});

	it("brings back the cookies set on the way", async () => {
		site.add("/gate", ({ headers }) =>
			headers.cookie === "seen=yes" ? "In" : { redirectTo: "/gate", headers: { "set-cookie": "seen=yes; Path=/" } },
		);

		expect(await makeClient().request(new URL(site.getUrl("/gate")), { method: "GET" })).toMatchObject({
			status: 200,
			redirects: [{ status: 302 }],
		});
	});

	it("brings back only the cookies that are for the next address, and none that a site deleted", async () => {
		const setCookies = ["a=1; Path=/", "b=2; Path=/admin", "c=3; Secure", "d=4; Domain=other.test", "old=; Max-Age=0"];
		for (const [i, setCookie] of setCookies.entries()) {
			site.add(`/r${i}`, { redirectTo: `/r${i + 1}`, headers: { "set-cookie": setCookie } });
		}
		site.add(`/r${setCookies.length}`, "In");
		const getCookies: ClientIdentity["getCookies"] = async () => [{ name: "old", value: "0" }];
		await makeClient({ getCookies }).request(new URL(site.getUrl("/r0")), { method: "GET" });

		const sent = site.getRequests().map(({ headers }) => headers.cookie);
		const both = "old=0; a=1; c=3";
		expect(sent).toEqual(["old=0", "old=0; a=1", "old=0; a=1", both, both, "a=1; c=3"]);
	});

	it.each([
		["an app", "store-app://open", { status: 302, error: null, finalUrl: "/r" }],
		["nowhere", "http://", { status: null, error: "It redirects to an invalid address", finalUrl: "/r" }],
	])("stops at a redirect to %s", async (_name, redirectTo, expected) => {
		site.add("/r", { redirectTo });
		const answer = await makeClient().request(new URL(site.getUrl("/r")), { method: "GET" });

		expect(answer).toMatchObject({ ...expected, finalUrl: site.getUrl(expected.finalUrl) });
	});

	it("makes a GET whose connection broke once more, and says where it failed", async () => {
		let count = 0;
		site.add("/shaky", () => (count++ === 0 ? { drop: "before" } : "Fine"));
		site.add("/r", { redirectTo: "/dropped" });
		site.add("/dropped", { drop: "before" });
		const client = makeClient();

		expect(await client.request(new URL(site.getUrl("/shaky")), { method: "GET" })).toMatchObject({ status: 200 });
		expect(waits).toEqual([1000]);
		expect(await client.request(new URL(site.getUrl("/r")), { method: "GET" })).toMatchObject({
			finalUrl: site.getUrl("/dropped"),
			status: null,
			failure: "dropped",
			redirects: [{ url: site.getUrl("/r") }],
		});
		expect(site.getRequests("/dropped")).toHaveLength(2);
		await client.request(new URL(site.getUrl("/dropped")), { method: "HEAD" });
		expect(site.getRequests("/dropped")).toHaveLength(3);
	});

	it("doesn't ask a host that refuses twice", async () => {
		const answer = await makeClient().request(new URL("http://127.0.0.1:1/"), { method: "GET" });

		expect(answer).toMatchObject({ status: null, failure: "unreachable", error: expect.stringContaining("REFUSED") });
		expect(waits).toEqual([]);
	});

	it("asks once more when the site has rested after too many requests", async () => {
		let count = 0;
		site.add("/busy", () => (count++ === 0 ? { status: 429, headers: { "retry-after": "7" } } : "Fine"));
		site.add("/always", { status: 429 });
		const client = makeClient();

		expect(await client.request(new URL(site.getUrl("/busy")), { method: "HEAD" })).toMatchObject({ status: 200 });
		expect(waits).toEqual([7000]);
		expect(await client.request(new URL(site.getUrl("/always")), { method: "HEAD" })).toMatchObject({ status: 429 });
		expect(site.getRequests("/always")).toHaveLength(2);
	});

	it("rejects when the crawl is cancelled", async () => {
		site.add("/slow", { delayMs: 60_000 });
		const controller = new AbortController();
		const asking = makeClient({}, controller.signal).request(new URL(site.getUrl("/slow")), { method: "GET" });
		setTimeout(() => controller.abort(new Error("stopped")), 20);

		await expect(asking).rejects.toThrow("stopped");
	});
});

describe("a SiteClient whose site sends no certificate for its issuer", () => {
	const URL_S = new URL("https://127.0.0.1/a");
	/** What Node was asked for, and what the browser was. */
	let asked: string[];
	let nodeCode: string;

	beforeEach(() => {
		asked = [];
		nodeCode = "UNABLE_TO_VERIFY_LEAF_SIGNATURE";
		httpClient.close();
		vi.spyOn(httpClient, "request").mockImplementation(async ({ url }) => {
			asked.push(`node ${url.pathname}`);
			throw Object.assign(new Error("No"), { code: nodeCode });
		});
	});

	/** Let the browser give this answer. */
	function answerInBrowser(status: number, headers: Record<string, string> = {}, body = ""): void {
		pageClient = {
			request: async ({ url }, read) => {
				asked.push(`browser ${url.pathname}`);
				return read({ status, headers, openBody: () => Readable.from([Buffer.from(body)]) });
			},
		};
	}

	it.each(["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "UNABLE_TO_GET_ISSUER_CERT"])(
		"asks the browser before it says that nothing works (%s)",
		async (code) => {
			nodeCode = code;
			answerInBrowser(200, { "content-type": "image/png" });

			expect(await makeClient().request(URL_S, { method: "HEAD" })).toMatchObject({
				status: 200,
				contentType: "image/png",
				finalUrl: URL_S.href,
				error: null,
				isFromBrowser: true,
			});
			expect(asked).toEqual(["node /a", "browser /a"]);
		},
	);

	it.each([
		"CERT_HAS_EXPIRED",
		"DEPTH_ZERO_SELF_SIGNED_CERT",
		"SELF_SIGNED_CERT_IN_CHAIN",
		"ERR_TLS_CERT_ALTNAME_INVALID",
	])("doesn't ask the browser about a certificate that is wrong (%s)", async (code) => {
		nodeCode = code;
		answerInBrowser(200);

		expect(await makeClient().request(URL_S, { method: "GET" })).toMatchObject({
			status: null,
			failure: "unreachable",
			isFromBrowser: false,
		});
		expect(asked).toEqual(["node /a"]);
	});

	it("asks only the browser from then on, robots.txt included, but Node for other sites", async () => {
		answerInBrowser(200, {}, "User-agent: *");
		const client = makeClient();
		const read = async ({ openBody }: Parameters<Parameters<typeof pageClient.request>[1]>[0]): Promise<string> =>
			String(await readBytes(openBody(), 100, 1000));

		expect(await client.request(URL_S, { method: "GET", read })).toMatchObject({ content: "User-agent: *" });
		expect(String((await client.fetchRobots("https://127.0.0.1/robots.txt")).body)).toBe("User-agent: *");
		await client.request(new URL("https://other.test/b"), { method: "GET" });
		expect(asked).toEqual(["node /a", "browser /a", "browser /robots.txt", "node /b", "browser /b"]);
	});

	it("follows the browser's redirects itself", async () => {
		pageClient = {
			request: async ({ url }, read) => {
				const isEnd = url.pathname === "/end";
				const headers: Record<string, string> = isEnd ? {} : { location: "/end" };
				return read({ status: isEnd ? 404 : 301, headers, openBody: () => Readable.from([]) });
			},
		};

		expect(await makeClient().request(URL_S, { method: "GET" })).toMatchObject({
			status: 404,
			finalUrl: "https://127.0.0.1/end",
			redirects: [{ url: URL_S.href, status: 301 }],
		});
	});

	it("gives the browser's reason when that gets no answer either, and tries a broken connection again", async () => {
		const request = vi.fn(() => Promise.reject(new RequestError("net::ERR_CERT_AUTHORITY_INVALID", "unreachable")));
		pageClient = { request };
		const client = makeClient();

		expect(await client.request(URL_S, { method: "GET" })).toMatchObject({
			status: null,
			failure: "unreachable",
			error: "net::ERR_CERT_AUTHORITY_INVALID",
		});
		expect(request).toHaveBeenCalledTimes(1);
		request.mockImplementation(() => Promise.reject(new RequestError("net::ERR_EMPTY_RESPONSE", "dropped")));
		expect(await client.request(URL_S, { method: "GET" })).toMatchObject({ failure: "dropped" });
		expect(request).toHaveBeenCalledTimes(3);
	});

	it("rejects when the browser fails, instead of blaming the address", async () => {
		pageClient = { request: () => Promise.reject(new BrowserError("Target closed")) };

		await expect(makeClient().request(URL_S, { method: "GET" })).rejects.toThrow("Target closed");
	});
});

describe("SiteClient.fetchRobots", () => {
	it("gives the file, or where it has moved, with the user's headers", async () => {
		site.add("/robots.txt", { type: "text/plain", body: "User-agent: *" });
		site.add("/moved.txt", { redirectTo: "/robots.txt" });
		const client = makeClient();
		const file = await client.fetchRobots(site.getUrl("/robots.txt"));

		expect({ ...file, body: String(file.body) }).toEqual({
			status: 200,
			location: null,
			body: "User-agent: *",
			isFinal: false,
		});
		expect(await client.fetchRobots(site.getUrl("/moved.txt"))).toMatchObject({ status: 302, location: "/robots.txt" });
		expect(site.getRequests("/robots.txt")).toMatchObject([{ headers: { "x-own": "1" } }]);
	});

	it.each([
		["7", 2, [7000]],
		["3600", 1, []],
	])("asks again after a 429 with Retry-After %s only when it is worth the wait", async (after, count, expected) => {
		site.add("/robots.txt", { status: 429, headers: { "retry-after": after } });
		const client = makeClient();
		const robots = new RobotsChecker((address) => client.fetchRobots(address), { sleep: async () => {} });

		expect(await robots.check(new URL(site.getUrl("/ok")))).toMatchObject({ isAllowed: false, status: 429 });
		expect(site.getRequests("/robots.txt")).toHaveLength(count);
		expect(waits).toEqual(expected);
	});

	it("rejects when there is no answer", async () => {
		await expect(makeClient().fetchRobots("http://127.0.0.1:1/robots.txt")).rejects.toThrow("REFUSED");
	});
});

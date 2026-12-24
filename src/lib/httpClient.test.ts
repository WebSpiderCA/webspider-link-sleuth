import type { FixtureSite } from "../../test/fixtures/fixtureSite";
import type { HttpAnswer } from "./httpClient";
import type { AddressInfo, Server } from "node:net";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createServer } from "node:net";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";

import { makeTestAuthority } from "../../test/fixtures/certificates";
import { startFixtureSite } from "../../test/fixtures/fixtureSite";
import { getRequestFailure, HttpClient, isChainIncomplete, readBytes, RequestError } from "./httpClient";

/** The certificates that this computer trusts. */
const trusted = vi.hoisted(() => ({ certs: [] as string[] }));
vi.mock("node:tls", async (importOriginal) => ({
	...(await importOriginal<object>()),
	getCACertificates: () => trusted.certs,
}));

const TIMEOUT_MS = 5000;
const LARGE_BYTES = 30_000_000;

let site: FixtureSite;
let client: HttpClient;

beforeEach(async () => {
	site = await startFixtureSite();
	client = new HttpClient();
});

afterEach(async () => {
	client.close();
	await site.close();
});

/** Read a whole body as text. */
async function readText(answer: HttpAnswer): Promise<string> {
	return (await readBytes(answer.openBody(), 10_000, TIMEOUT_MS)).toString();
}

/** Get a path of the site. */
async function get<T>(path: string, read: (answer: HttpAnswer) => Promise<T>, timeoutMs = TIMEOUT_MS): Promise<T> {
	return client.request({ url: new URL(site.getUrl(path)), method: "GET", headers: {}, timeoutMs }, read);
}

describe("HttpClient", () => {
	it("gives the status and headers of any answer, and follows no redirect", async () => {
		site.add("/r", { redirectTo: "/next", headers: { "Set-Cookie": "a=1", "X-Test": "yes" } });

		expect(await get("/r", async ({ status, headers }) => ({ status, headers }))).toMatchObject({
			status: 302,
			headers: { location: "/next", "set-cookie": "a=1", "x-test": "yes" },
		});
		expect(await get("/none", async ({ status }) => status)).toBe(404);
		expect(site.getRequests().map(({ path }) => path)).toEqual(["/r", "/none"]);
	});

	it("sends the method and headers", async () => {
		site.add("/", "Home");
		const url = new URL(site.getUrl("/"));
		await client.request({ url, method: "HEAD", headers: { "x-test": "1" }, timeoutMs: TIMEOUT_MS }, async () => {});

		expect(site.getRequests()).toMatchObject([{ method: "HEAD", headers: { "x-test": "1" } }]);
	});

	it.each([
		["gzip", gzipSync],
		["deflate", deflateSync],
		["br", brotliCompressSync],
	])("undoes %s", async (encoding, compress) => {
		site.add("/", { body: compress("Hello"), type: "text/plain", headers: { "content-encoding": encoding } });

		expect(await get("/", readText)).toBe("Hello");
	});

	it("leaves the compression as it is when asked", async () => {
		const body = gzipSync("Hello");
		site.add("/", { body, type: "text/plain", headers: { "content-encoding": "gzip" } });

		expect(await get("/", ({ openBody }) => readBytes(openBody(true), 1000, TIMEOUT_MS))).toEqual(body);
	});

	it("gives a broken compression as an error, also to someone who reads late", async () => {
		const body = gzipSync("Hello").subarray(0, -9);
		site.add("/", { body, type: "text/plain", headers: { "content-encoding": "gzip" } });

		const reading = get("/", async ({ openBody }) => {
			const opened = openBody();
			await new Promise((resolve) => setTimeout(resolve, 100));
			return readBytes(opened, 1000, TIMEOUT_MS);
		});
		await expect(reading).rejects.toMatchObject({ code: "Z_BUF_ERROR" });
	});

	it("doesn't download a body that nobody reads", async () => {
		let sentBytes = 0;
		const server = createServer((socket) => {
			socket.on("error", () => {});
			socket.once("data", () => {
				socket.write(`HTTP/1.1 200 OK\r\nContent-Length: ${LARGE_BYTES}\r\n\r\n`);
				const piece = Buffer.alloc(64 * 1024);
				const send = (): void => {
					while (!socket.destroyed && sentBytes < LARGE_BYTES && socket.write(piece)) sentBytes += piece.length;
				};
				socket.on("drain", send);
				send();
			});
		});
		const url = await listen(server);
		const size = await client.request(
			{ url, method: "GET", headers: {}, timeoutMs: TIMEOUT_MS },
			async ({ headers }) => headers["content-length"],
		);
		await new Promise((resolve) => server.close(resolve));

		expect(size).toBe(String(LARGE_BYTES));
		expect(sentBytes).toBeLessThan(LARGE_BYTES / 2);
	});

	it("reads no more of a body than asked", async () => {
		site.add("/", { body: "x".repeat(5000), type: "text/plain" });

		expect(await get("/", async (answer) => (await readBytes(answer.openBody(), 100, TIMEOUT_MS)).length)).toBe(101);
	});

	it("doesn't wait for ever for a body that comes in drops", async () => {
		const server = createServer((socket) => {
			socket.on("error", () => {});
			socket.write("HTTP/1.1 200 OK\r\n\r\n");
			const timer = setInterval(() => socket.write("x"), 20);
			socket.on("close", () => clearInterval(timer));
		});
		const url = await listen(server);
		const reading = client.request({ url, method: "GET", headers: {}, timeoutMs: TIMEOUT_MS }, ({ openBody }) =>
			readBytes(openBody(), 10_000, 200),
		);
		const err: unknown = await reading.catch((error: unknown) => error);
		await new Promise((resolve) => server.close(resolve));

		expect(String(err)).toContain("didn't arrive whole within 0.2 seconds");
		expect(getRequestFailure(err)).toBe("timeout");
	});

	it.each([
		["the connection breaks before the answer", { drop: "before" as const }, "dropped"],
		["nothing comes in time", { delayMs: 60_000 }, "timeout"],
		["the body breaks off", { body: "x".repeat(5000), drop: "middle" as const }, "dropped"],
		["the body stops coming", { body: "x".repeat(5000), bodyDelayMs: 60_000 }, "timeout"],
	])("fails when %s", async (_name, answer, failure) => {
		site.add("/", answer);
		const err: unknown = await get("/", readText, 300).catch((error: unknown) => error);

		expect(err).toBeInstanceOf(Error);
		expect(getRequestFailure(err)).toBe(failure);
	});

	it("tells an answer that isn't HTTP, and a closed port, apart", async () => {
		const server = createServer((socket) => socket.resume().end("nonsense\r\n\r\n"));
		const url = await listen(server);
		const request = { url, method: "GET" as const, headers: {}, timeoutMs: TIMEOUT_MS };
		const garbled: unknown = await client.request(request, readText).catch((error: unknown) => error);
		await new Promise((resolve) => server.close(resolve));
		const refused: unknown = await client.request(request, readText).catch((error: unknown) => error);

		expect([garbled, refused].map(getRequestFailure)).toEqual(["dropped", "unreachable"]);
	});

	it("takes headers over Node's own limit, and ones that break the rules", async () => {
		const server = createServer((socket) => {
			socket.on("error", () => {});
			socket.once("data", () =>
				socket.end(`HTTP/1.1 200 OK\r\nX-Long: ${"x".repeat(100_000)}\r\nBad: a\x01b\r\nContent-Length: 0\r\n\r\n`),
			);
		});
		const url = await listen(server);
		const request = { url, method: "GET" as const, headers: {}, timeoutMs: TIMEOUT_MS };

		expect(await client.request(request, async ({ status }) => status)).toBe(200);
		await new Promise((resolve) => server.close(resolve));
	});

	it("ends at once with the reason when cancelled", async () => {
		site.add("/slow", { delayMs: 60_000 });
		const controller = new AbortController();
		const request = { url: new URL(site.getUrl("/slow")), method: "GET" as const, headers: {}, timeoutMs: 60_000 };
		const asking = client.request({ ...request, signal: controller.signal }, readText);
		setTimeout(() => controller.abort(new Error("stopped")), 20);

		await expect(asking).rejects.toThrow("stopped");
		await expect(client.request({ ...request, signal: controller.signal }, readText)).rejects.toThrow("stopped");
		expect(site.getRequests()).toHaveLength(1);
	});
});

describe("HttpClient with https", () => {
	const authority = makeTestAuthority();
	trusted.certs.push(authority.rootCert);

	it.each([
		["a good certificate", {}, 200, false],
		["one whose issuer the site doesn't send", { issuer: "middle" as const }, "UNABLE_TO_VERIFY_LEAF_SIGNATURE", true],
		["a self-signed one", { issuer: "site" as const }, "DEPTH_ZERO_SELF_SIGNED_CERT", false],
		["one that has ended", { endDays: -1 }, "CERT_HAS_EXPIRED", false],
		["one for another name", { host: "elsewhere.test" }, "ERR_TLS_CERT_ALTNAME_INVALID", false],
		[
			"one that has ended, whose issuer is missing",
			{ issuer: "middle" as const, endDays: -1 },
			"CERT_HAS_EXPIRED",
			false,
		],
	])("tells what is wrong with %s", async (_name, options, expected, isIncomplete) => {
		const secureSite = await startFixtureSite(authority.makeSite(options));
		secureSite.add("/", "Home");
		const request = { url: new URL(secureSite.getOtherSiteUrl("/")), method: "GET" as const, headers: {} };
		const lax = new HttpClient({ ignoreHttpsErrors: true });
		const ask = async (asker: HttpClient): Promise<unknown> =>
			asker.request({ ...request, timeoutMs: TIMEOUT_MS }, async ({ status }) => status).catch((err: unknown) => err);
		const outcome = await ask(client);
		const laxOutcome = await ask(lax);
		lax.close();
		await secureSite.close();

		if (expected === 200) expect(outcome).toBe(200);
		else expect(outcome).toMatchObject({ code: expected });
		expect(isChainIncomplete(outcome)).toBe(isIncomplete);
		expect(laxOutcome).toBe(200);
	});
});

describe("getRequestFailure", () => {
	it("takes the word of an error that knows", () => {
		expect(getRequestFailure(new RequestError("Late", "timeout"))).toBe("timeout");
	});
});

/** Start a server on a free port of this computer, and get its address. */
async function listen(server: Server): Promise<URL> {
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
}

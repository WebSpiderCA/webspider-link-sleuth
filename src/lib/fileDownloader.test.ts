import type { FixtureAnswer, FixtureSite } from "../../test/fixtures/fixtureSite";
import type { Download } from "./fileDownloader";

import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startFixtureSite } from "../../test/fixtures/fixtureSite";
import { DownloadStore } from "./downloadStore";
import { FileDownloader, getLength } from "./fileDownloader";
import { HttpClient } from "./httpClient";
import { SiteAccess } from "./siteAccess";
import { SiteClient } from "./siteClient";
import { SiteDelay } from "./siteDelay";

const LOGGER = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
const VIDEO = Buffer.alloc(50_000, "video");

let site: FixtureSite;
let httpClient: HttpClient;
let folder: string;
let downloader: FileDownloader;

beforeEach(async () => {
	site = await startFixtureSite();
	httpClient = new HttpClient();
	folder = await mkdtemp(join(tmpdir(), "webspider-download-"));
	const access = new SiteAccess(new SiteDelay(0), LOGGER, () => true);
	const identity = { userAgent: "Tester/1.0", lang: "en", getOwnHeaders: () => ({}), getCookies: async () => [] };
	const client = new SiteClient(httpClient, httpClient, access, identity, { timeoutMs: 2000, sleep: async () => {} });
	downloader = new FileDownloader(client, new DownloadStore(folder, { maxFileBytes: 100_000, maxTotalBytes: 10 ** 6 }));
});

afterEach(async () => {
	httpClient.close();
	await site.close();
	await rm(folder, { recursive: true, force: true });
});

/** Let the site answer something at an address, and download it. */
function download(answer: FixtureAnswer, path = "/file", isPageWanted = false): Promise<Download> {
	site.add(path, answer);
	return downloader.download(new URL(site.getUrl(path)), { isPageWanted });
}

/** Get the bytes of a download that must have worked. */
async function readSaved(result: Download): Promise<Buffer> {
	if (result.type !== "saved") throw new Error(`Not saved: ${JSON.stringify(result)}`);
	return readFile(result.file.path);
}

describe("FileDownloader", () => {
	it("saves the whole video, and never asks for a piece of it", async () => {
		const result = await download({ type: "video/mp4", body: VIDEO, hasRanges: true });
		expect((await readSaved(result)).equals(VIDEO)).toBe(true);
		expect(site.getRequests("/file").map(({ headers }) => headers.range)).toEqual([undefined]);
	});

	it("doesn't save a piece the site sends without being asked", async () => {
		const piece = { type: "video/mp4", status: 206, body: VIDEO.subarray(0, 1000) };
		const result = await download({ ...piece, headers: { "content-range": "bytes 0-999/50000" } });
		expect(result).toMatchObject({ type: "failed", error: "The site sent only a piece of it" });
		expect(await download({ ...piece, headers: { "content-range": "bytes 0-999/1000" } })).toMatchObject({
			type: "saved",
		});
		expect(await download(piece)).toMatchObject({ type: "failed" });
		// It says that it is all of the file, and sends less, with or without a length.
		for (const hasNoLength of [false, true]) {
			const short = await download({ ...piece, hasNoLength, headers: { "content-range": "bytes 0-1999/2000" } });
			expect(short).toMatchObject({ type: "failed", error: "1000 bytes came instead of 2000" });
		}
	});

	it("asks once more when the connection drops halfway, and then saves nothing", async () => {
		let count = 0;
		site.add("/twice", () => ({ type: "video/mp4", body: VIDEO, drop: ++count === 1 ? "middle" : undefined }));
		const result = await downloader.download(new URL(site.getUrl("/twice")));
		expect((await readSaved(result)).equals(VIDEO)).toBe(true);

		expect(await download({ type: "video/mp4", body: VIDEO, drop: "middle" })).toMatchObject({
			type: "failed",
			answer: { status: null },
		});
		expect(site.getRequests("/file")).toHaveLength(2);
		await downloader.download(new URL(site.getUrl("/file")), { isRetried: false });
		expect(site.getRequests("/file")).toHaveLength(3);
		// Only the first one's file.
		expect(await readdir(folder)).toHaveLength(1);
	});

	it("undoes a compression it knows, and refuses others", async () => {
		const body = gzipSync("body { color: red }");
		const result = await download({ type: "text/css", body, headers: { "content-encoding": "gzip" } });
		expect(String(await readSaved(result))).toBe("body { color: red }");

		const other = await download({ type: "text/css", body, headers: { "content-encoding": "zstd" } });
		expect(other).toMatchObject({ type: "failed", error: expect.stringContaining("(zstd)") });
		const cut = await download({
			type: "text/css",
			body: body.subarray(0, -9),
			headers: { "content-encoding": "gzip" },
		});
		expect(cut).toMatchObject({ type: "failed" });
	});

	it("keeps an archive compressed that is sent as compressed content", async () => {
		const body = gzipSync("tar");
		const headers = { "content-encoding": "gzip" };
		const byName = await download({ type: "application/x-tar", body, headers }, "/a.tar.gz");
		expect((await readSaved(byName)).equals(body)).toBe(true);
		const byType = await download({ type: "application/x-gzip", body, headers }, "/a");
		expect((await readSaved(byType)).equals(body)).toBe(true);
	});

	it("saves an empty file, but not an answer without one", async () => {
		expect(await readSaved(await download({ type: "text/css", body: "" }))).toHaveLength(0);
		expect(await download({ status: 204 })).toMatchObject({ type: "failed", error: "HTTP 204, without a file" });
		expect(await download({ status: 304 })).toMatchObject({ type: "failed" });
	});

	it("tells broken, blocked and too large apart", async () => {
		expect(await download({ status: 404, body: "no" })).toMatchObject({ type: "failed", error: "HTTP 404" });
		expect(await download({ status: 403, body: "no" })).toMatchObject({ type: "blocked", error: "HTTP 403" });
		const challenge = { body: "<p>Are you human?", headers: { "cf-mitigated": "challenge" } };
		expect(await download(challenge)).toMatchObject({ type: "blocked" });
		expect(await download({ type: "x/y", body: Buffer.alloc(100_001) })).toMatchObject({
			type: "skipped",
			reason: "max-size",
		});
		expect(await readdir(folder)).toEqual([]);
	});

	it("leaves a page alone when it is wanted as one", async () => {
		const page = { body: "<title>Page</title>" };
		expect(await download(page, "/Node.js", true)).toMatchObject({ type: "page" });
		expect(String(await readSaved(await download(page, "/Node.js")))).toBe("<title>Page</title>");
	});

	it("follows redirects", async () => {
		site.add("/moved.pdf", { redirectTo: "/file" });
		site.add("/file", { type: "application/pdf", body: "%PDF" });
		const result = await downloader.download(new URL(site.getUrl("/moved.pdf")));
		expect(result.answer).toMatchObject({
			finalUrl: site.getUrl("/file"),
			redirects: [{ url: site.getUrl("/moved.pdf"), status: 302 }],
		});
	});
});

describe("getLength", () => {
	it("reads the length, unless the answer comes in chunks", () => {
		expect(getLength({ "content-length": "12" })).toBe(12);
		expect(getLength({ "content-length": "12", "transfer-encoding": "chunked" })).toBeNull();
		expect(getLength({ "content-length": "12, 12" })).toBeNull();
		expect(getLength({})).toBeNull();
	});
});

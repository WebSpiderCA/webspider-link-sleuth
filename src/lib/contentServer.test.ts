import type { TestReply } from "../../test/fixtures/appClient";

import { mkdir, mkdtemp, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ask } from "../../test/fixtures/appClient";
import { ContentServer } from "./contentServer";

const LOGGER = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
const REPORT_NAMES = ["report.html", "urls.csv", "report.json"];

let folder: string;
let server: ContentServer;

beforeEach(async () => {
	vi.clearAllMocks();
	folder = await mkdtemp(join(tmpdir(), "webspider-content-"));
	server = new ContentServer(LOGGER);
	await server.start();
});

afterEach(async () => {
	await server.close();
	await rm(folder, { recursive: true, force: true });
});

/** Write files into the folder. */
async function write(files: Record<string, string>): Promise<void> {
	for (const [name, text] of Object.entries(files)) {
		await mkdir(join(folder, name, ".."), { recursive: true });
		await writeFile(join(folder, name), text);
	}
}

/** Show the folder as a report, and get the report's address. */
function addReport(jobId = "1"): string {
	return server.addSite(jobId, { mode: "check", folder, fileNames: REPORT_NAMES, hasPage: true }).main ?? "";
}

/** Show the folder as a mirror with these entries, and get its address. */
async function addMirror(entries: Record<string, unknown>[], startUrls = ["https://site.test/"]): Promise<string> {
	await write({ "mirror.json": JSON.stringify({ entries, startUrls }) });
	return server.addSite("1", { mode: "mirror", folder, fileNames: [], hasPage: true }).main ?? "";
}

/** Get the status and text of an answer. */
function getBasics({ status, text }: TestReply): [number, string] {
	return [status, text];
}

describe("ContentServer", () => {
	it("gives each job a name of its own that nobody can guess", () => {
		const [first, second] = [addReport("1"), addReport("2")];
		expect(first).toMatch(/^http:\/\/[\da-f]{32}\.localhost:\d+\/report\.html$/);
		expect(new URL(first).host).not.toBe(new URL(second).host);
	});

	it("shows a report under a policy of its own, and only saves its other files", async () => {
		await write({ "report.html": "<h1>Report</h1>", "urls.csv": "a", "report.json": "{}", "notes.txt": "mine" });
		const { main, files } = server.addSite("1", { mode: "check", folder, fileNames: REPORT_NAMES, hasPage: true });

		const report = await ask(main ?? "", "/report.html");
		expect(getBasics(report)).toEqual([200, "<h1>Report</h1>"]);
		expect(report.headers).toMatchObject({
			"content-type": "text/html; charset=utf-8",
			"x-content-type-options": "nosniff",
			"referrer-policy": "no-referrer",
			"cross-origin-resource-policy": "same-origin",
		});
		expect(report.headers["content-security-policy"]).toContain("default-src 'none'");
		expect(report.headers["access-control-allow-origin"]).toBeUndefined();

		expect(files.map(({ name }) => name)).toEqual(["urls.csv", "report.json"]);
		const csv = await ask(files[0].url, "/urls.csv");
		expect(csv.headers).toMatchObject({
			"content-type": "text/csv; charset=utf-8",
			"content-disposition": "attachment",
		});
		for (const path of ["/notes.txt", "/", "/../report.html", "/%2e%2e/x", "/REPORT.HTML", "/%"]) {
			expect((await ask(main ?? "", path)).status).toBe(404);
		}
	});

	it("shows only the files that a mirror lists, with their types", async () => {
		await write({ "site.test/a b.html": "A", "site.test/s": "S", "own.txt": "mine", ".webspider-mirror/x": "x" });
		const address = await addMirror([
			{ relPath: "site.test/a b.html", kind: "page", contentType: "text/html", url: "https://site.test/" },
			{ relPath: "site.test/s", kind: "asset", contentType: "text/x\r\nSet-Cookie: a=b", url: "https://site.test/s" },
			{ relPath: "../../outside", kind: "asset", contentType: "text/html", url: "https://site.test/o" },
		]);

		const page = await ask(address, "/site.test/a%20b.html?x=1");
		expect(getBasics(page)).toEqual([200, "A"]);
		expect(page.headers["content-type"]).toBe("text/html");
		expect(page.headers["x-content-type-options"]).toBe("nosniff");
		expect(page.headers["content-security-policy"]).toBe("frame-ancestors 'self'");
		expect((await ask(address, "/site.test/s")).headers["content-type"]).toBe("application/octet-stream");
		for (const path of ["/own.txt", "/mirror.json", "/.webspider-mirror/x", "/site.test/", "/../../outside"]) {
			expect((await ask(address, path)).status).toBe(404);
		}
		expect(LOGGER.error).not.toHaveBeenCalled();
	});

	it("leads from the top to the start address's page, a redirect included, or else to the first page", async () => {
		const page = { kind: "page", contentType: "text/html", relPath: "a/first.html", url: "https://site.test/first" };
		const home = { ...page, relPath: "a/hömé #1.html", url: "https://site.test/en/" };
		const getHome = async (entries: Record<string, unknown>[]): Promise<string | undefined> =>
			(await ask(await addMirror(entries), "/")).headers.location;

		expect(await getHome([page, { ...home, redirectedFrom: ["https://site.test/"] }])).toBe(
			"/a/h%C3%B6m%C3%A9%20%231.html",
		);
		expect(await getHome([page, home])).toBe("/a/first.html");
		expect((await ask(await addMirror([]), "/")).status).toBe(404);
	});

	it.each(["/other.test/x", "//other.test/x", "", ".", "..", "a/..", "./b.html", "a//b.html", "a/"])(
		"never leads from the top to %j, which another website or the top itself could be",
		async (relPath) => {
			await write({ "a/b.html": "B", "other.test/x": "X" });
			const page = { kind: "page", contentType: "text/html", url: "https://site.test/" };
			expect((await ask(await addMirror([{ ...page, relPath }]), "/")).status).toBe(404);
			// The next page is the first one then.
			const entries = [
				{ ...page, relPath },
				{ ...page, relPath: "a/b.html", url: "https://site.test/b" },
			];
			const address = await addMirror(entries);
			expect((await ask(address, "/")).headers.location).toBe("/a/b.html");
			expect((await ask(address, `/${encodeURIComponent(relPath)}`)).status).toBe(relPath === "" ? 302 : 404);
		},
	);

	it("sees that a mirror was brought up to date", async () => {
		await write({ "a.html": "A", "b.html": "B" });
		const page = { kind: "page", contentType: "text/html", url: "https://site.test/" };
		const address = await addMirror([{ ...page, relPath: "a.html" }]);
		expect((await ask(address, "/b.html")).status).toBe(404);
		await write({ "mirror.json": JSON.stringify({ entries: [{ ...page, relPath: "b.html", title: "New" }] }) });
		expect((await ask(address, "/b.html")).status).toBe(200);
	});

	it("sees it even when the new list is as long, and has the time of the old one", async () => {
		await write({ "a.html": "A", "b.html": "B" });
		const page = { kind: "page", contentType: "text/html", url: "https://site.test/" };
		const address = await addMirror([{ ...page, relPath: "a.html" }]);
		const [path, newPath] = ["mirror.json", "new.json"].map((name) => join(folder, name));
		const time = new Date(1_700_000_000_000);
		await utimes(path, time, time);
		expect((await ask(address, "/b.html")).status).toBe(404);

		await writeFile(newPath, (await readFile(path, "utf8")).replace("a.html", "b.html"));
		await utimes(newPath, time, time);
		await rename(newPath, path);
		expect((await ask(address, "/b.html")).status).toBe(200);
	});

	it("has no address for a mirror without a page", () => {
		const content = { mode: "mirror", folder, fileNames: [], hasPage: false } as const;
		expect(server.addSite("1", content)).toEqual({ main: null, files: [] });
	});

	it("answers no other name, no other website and no other method", async () => {
		await write({ "report.html": "R" });
		const address = addReport();
		const { host, port, origin } = new URL(address);
		const getStatus = async (options: Parameters<typeof ask>[2]): Promise<number> =>
			(await ask(address, "/report.html", options)).status;

		expect(await getStatus({ headers: { Origin: origin } })).toBe(200);
		for (const Host of [`127.0.0.1:${port}`, `localhost:${port}`, `x.localhost:${port}`, "evil.test", `a.${host}`]) {
			expect(await getStatus({ headers: { Host } })).toBe(403);
		}
		expect(await getStatus({ headers: { Host: host.replace(port, "1") } })).toBe(403);
		for (const Origin of ["http://evil.test", "null", `http://x.localhost:${port}`]) {
			expect(await getStatus({ headers: { Origin } })).toBe(403);
		}
		for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) expect(await getStatus({ method })).toBe(405);
	});

	it("forgets a job's address, and says so when its files are gone", async () => {
		await write({ "report.html": "R" });
		const address = addReport();
		await rm(join(folder, "report.html"));
		expect(getBasics(await ask(address, "/report.html"))).toEqual([404, expect.stringContaining("isn't there")]);
		server.removeSite("1");
		expect((await ask(address, "/report.html")).status).toBe(403);
	});
});

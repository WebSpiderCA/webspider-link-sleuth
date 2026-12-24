import type { MirrorManifest } from "../../src/types/mirror";
import type { FixtureSite } from "../fixtures/fixtureSite";
import type { Browser } from "playwright-core";

import { mkdir, mkdtemp, open, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PageVisitor } from "../../src/lib/pageVisitor";
import { startFixtureSite } from "../fixtures/fixtureSite";
import { listFiles, LOGGER, runMirror } from "../fixtures/mirrorRun";
import { makePage, PNG_BYTES } from "../fixtures/sampleSite";

const PNG = { type: "image/png", body: PNG_BYTES };

let site: FixtureSite;
let folder: string;
/** The mirror's folder for the host. */
let hostFolder: string;

beforeEach(async () => {
	vi.clearAllMocks();
	site = await startFixtureSite();
	folder = await mkdtemp(join(tmpdir(), "webspider-again-"));
	hostFolder = join(folder, new URL(site.getUrl("/")).host.replace(":", "_"));
	site.add("/", makePage("Home", '<a href="/a.html">A</a> <a href="/b.html">B</a> <img src="/a.png">'));
	site.add("/a.html", makePage("A", ""));
	site.add("/b.html", makePage("B", ""));
	site.add("/a.png", PNG);
});

afterEach(async () => {
	vi.restoreAllMocks();
	await site.close();
	await rm(folder, { recursive: true, force: true });
});

/** Read the manifest on the disk. */
async function readManifest(): Promise<MirrorManifest> {
	return JSON.parse(await readFile(join(folder, "mirror.json"), "utf8")) as MirrorManifest;
}

/** Read a file of the host. */
async function readHostFile(name: string): Promise<string> {
	return readFile(join(hostFolder, name), "utf8");
}

describe("a second mirror into the same folder", () => {
	it("brings the copy up to date, and leaves everything alone that isn't the first one's", async () => {
		await runMirror(site.getUrl("/"), folder);
		await writeFile(join(hostFolder, "notes.txt"), "mine");
		await writeFile(join(hostFolder, "a.html"), "edited by hand");
		site.add("/", makePage("New home", '<a href="/a.html">A</a> <a href="/notes.txt">N</a> <a href="/c.html">C</a>'));
		site.add("/c.html", makePage("C", ""));
		site.add("/notes.txt", { type: "text/plain", body: "the site's" });

		const { manifest } = await runMirror(site.getUrl("/"), folder);

		expect(manifest).toMatchObject({ state: "finished", summary: { pages: 2, errors: 2 } });
		expect(await readHostFile("notes.txt")).toBe("mine");
		expect(await readHostFile("a.html")).toBe("edited by hand");
		expect(manifest.errors.map(({ url, error }) => [url, /didn't make/.test(error)])).toEqual([
			[site.getUrl("/a.html"), true],
			[site.getUrl("/notes.txt"), true],
		]);
		const home = await readHostFile("index.html");
		expect(home).toContain("New home");
		expect(home).toContain(`href="${site.getUrl("/a.html")}"`);
		expect(home).toContain('href="c.html"');
		// What the site doesn't have any more is still there, and still known as ours.
		expect(await readHostFile("b.html")).toContain("B");
		expect(manifest.oldFiles.map(({ relPath }) => relPath.split("/")[1]).sort()).toEqual(["a.html", "a.png", "b.html"]);

		site.add("/", makePage("Third home", '<a href="/b.html">B</a>'));
		site.add("/b.html", makePage("New B", ""));
		expect((await runMirror(site.getUrl("/"), folder)).manifest.errors).toEqual([]);
		expect(await readHostFile("b.html")).toContain("New B");
	});

	it("keeps every file that is there with --skip-existing, whoever made it", async () => {
		await mkdir(hostFolder);
		await writeFile(join(hostFolder, "a.html"), "mine");
		await expect(runMirror(site.getUrl("/"), folder)).rejects.toThrow("didn't make");
		expect(await listFiles(folder)).toHaveLength(1);

		const { manifest } = await runMirror(site.getUrl("/"), folder, { skipExisting: true });

		expect(await readHostFile("a.html")).toBe("mine");
		expect(await readHostFile("index.html")).toContain('href="a.html"');
		expect(manifest.entries.find(({ url }) => url === site.getUrl("/a.html"))).toMatchObject({ hash: null, size: 4 });
		// It is still not ours.
		expect((await runMirror(site.getUrl("/"), folder)).manifest.errors).toHaveLength(1);
		expect(await readHostFile("a.html")).toBe("mine");
	});

	it("leaves a finished copy as it was when it is cancelled", async () => {
		await runMirror(site.getUrl("/"), folder);
		const before = await readFile(join(folder, "mirror.json"), "utf8");
		site.add("/", makePage("New home", '<a href="/hang">Hang</a>'));
		site.add("/hang", { delayMs: 60_000 });
		const canceller = new AbortController();
		const running = runMirror(site.getUrl("/"), folder, {}, { signal: canceller.signal });
		await vi.waitFor(() => expect(site.getRequests("/hang")).toHaveLength(1), 20_000);
		canceller.abort(new Error("cancelled"));

		const { manifest, isOldCopyKept, homePath } = await running;

		expect({ isOldCopyKept, homePath }).toEqual({ isOldCopyKept: true, homePath: null });
		expect(manifest).toMatchObject({ state: "unfinished", stopReason: "cancelled", entries: [] });
		expect(await readFile(join(folder, "mirror.json"), "utf8")).toBe(before);
		expect(await readHostFile("index.html")).toContain("<h1>Home</h1>");
		expect(await listFiles(folder)).toHaveLength(5);
	});

	it("is refused while the first one still runs", async () => {
		site.add("/", { delayMs: 1000, body: makePage("Slow", "") });
		const first = runMirror(site.getUrl("/"), folder);
		await vi.waitFor(() => expect(site.getRequests("/")).toHaveLength(1), 20_000);

		await expect(runMirror(site.getUrl("/"), folder)).rejects.toThrow("Another mirror is being saved");
		expect((await first).manifest.state).toBe("finished");
	});
});

describe("a mirror that ends early", () => {
	it("says so and leaves a copy that works when it is cancelled, and is replaced by the next one", async () => {
		site.add("/", makePage("Home", '<a href="/a.html">A</a> <img src="/a.png"> <video src="/film.mp4"></video>'));
		site.add("/a.html", makePage("A", '<a href="/hang">Hang</a>'));
		site.add("/hang", { delayMs: 60_000 });
		// Half of it comes, and nothing more.
		site.add("/film.mp4", { type: "video/mp4", body: Buffer.alloc(200_000), bodyDelayMs: 60_000 });
		const canceller = new AbortController();
		const running = runMirror(site.getUrl("/"), folder, {}, { signal: canceller.signal });
		await vi.waitFor(() => expect(site.getRequests("/hang")).toHaveLength(1), 20_000);
		expect(await readManifest()).toMatchObject({ state: "unfinished", stopReason: null, finishedAt: null });
		canceller.abort(new Error("cancelled"));

		const { manifest } = await running;

		expect(await readManifest()).toMatchObject({ state: "unfinished", stopReason: "cancelled", stopError: null });
		expect(manifest.skipped.map(({ url, reason }) => [new URL(url).pathname, reason])).toEqual([
			["/film.mp4", "stopped"],
			["/hang", "stopped"],
		]);
		// No part of the film, and no temporary files.
		expect((await listFiles(folder)).map((path) => path.split("/").at(-1))).toEqual([
			"a.html",
			"a.png",
			"index.html",
			"mirror.json",
		]);
		const home = await readHostFile("index.html");
		expect(home).toContain('href="a.html"');
		expect(home).toContain(`src="${site.getUrl("/film.mp4")}"`);

		site.add("/", makePage("Home again", ""));
		expect((await runMirror(site.getUrl("/"), folder)).manifest.state).toBe("finished");
		expect(await readHostFile("index.html")).toContain("Home again");
	});

	it("says so when the disk is full, and keeps what was saved", async () => {
		site.add("/", makePage("Home", '<img src="/a.png"> <a href="/big.zip">Big</a>'));
		site.add("/big.zip", { type: "application/zip", body: Buffer.alloc(50_000) });
		const { manifest } = await runMirror(
			site.getUrl("/"),
			folder,
			{},
			{
				openFile: async (path) => {
					const file = await open(path, "wx");
					return {
						writeFile: async (data) => {
							if ((data as Buffer).length > 10_000) throw Object.assign(new Error("full"), { code: "ENOSPC" });
							await file.writeFile(data);
						},
						close: () => file.close(),
					};
				},
			},
		);

		expect(manifest).toMatchObject({
			state: "unfinished",
			stopReason: "failed",
			stopError: "A temporary file can't be written (ENOSPC). The disk is full.",
		});
		expect(await readManifest()).toMatchObject({ state: "unfinished", stopReason: "failed" });
		expect(manifest.skipped).toEqual([{ url: site.getUrl("/big.zip"), reason: "stopped" }]);
		expect(await listFiles(folder)).toHaveLength(manifest.entries.length + 1);
		expect(await readHostFile("index.html")).toContain(`href="${site.getUrl("/big.zip")}"`);
	});

	it("links to the site for a file whose place is taken at the last moment, and still knows its own files", async () => {
		site.add("/", makePage("Home", '<img src="/a.png">'));
		let count = 0;
		let isDiskFull = false;
		// The third file is the page with its links changed: the others have their places by then.
		const openFile = async (path: string): ReturnType<typeof open> => {
			if (++count === 3) {
				await mkdir(hostFolder);
				await writeFile(join(hostFolder, "a.png"), "mine");
			}
			if (count > 3 && isDiskFull) throw Object.assign(new Error("full"), { code: "ENOSPC" });
			return open(path, "wx");
		};
		const { manifest } = await runMirror(site.getUrl("/"), folder, {}, { openFile });

		expect(manifest).toMatchObject({
			state: "finished",
			summary: { pages: 1, assets: 0, errors: 1, rewrittenLinks: 0 },
		});
		expect(await readHostFile("a.png")).toBe("mine");
		expect(await readHostFile("index.html")).toContain(`src="${site.getUrl("/a.png")}"`);

		site.add("/", makePage("Home again", ""));
		expect((await runMirror(site.getUrl("/"), folder)).manifest.errors).toEqual([]);
		expect(await readHostFile("index.html")).toContain("Home again");

		// The same, and the disk is full when the page is to be written again.
		await rm(hostFolder, { recursive: true });
		site.add("/", makePage("Home", '<img src="/a.png">'));
		[count, isDiskFull] = [0, true];
		await runMirror(site.getUrl("/"), folder, {}, { openFile });
		const [stopError, note] = [/ENOSPC/, /couldn't be saved/].map((text) => expect.stringMatching(text) as string);
		const end = { state: "unfinished", stopReason: "failed", stopError, entries: [{ note }] };
		expect(await readManifest()).toMatchObject(end);
	});

	it("says so when the browser is gone", async () => {
		site.add("/", makePage("Home", '<a href="/hang">Hang</a>'));
		site.add("/hang", { delayMs: 60_000 });
		let browser: Browser | null = null;
		const visit = PageVisitor.prototype.visit;
		vi.spyOn(PageVisitor.prototype, "visit").mockImplementation(function (this: PageVisitor, url, read, onOpen) {
			return visit.call(this, url, read, (page) => {
				browser = page.context().browser();
				onOpen?.(page);
			}) as never;
		});
		const running = runMirror(site.getUrl("/"), folder);
		await vi.waitFor(() => expect(site.getRequests("/hang")).toHaveLength(1), 20_000);
		await browser!.close();

		const { manifest } = await running;
		expect(manifest).toMatchObject({
			state: "unfinished",
			stopReason: "failed",
			stopError: "The browser stopped unexpectedly",
			summary: { pages: 1, errors: 0 },
		});
		expect(LOGGER.error).toHaveBeenCalledTimes(1);
	});

	it("leaves nothing behind when it can't start", async () => {
		const outputDir = join(folder, "new");
		const browser = { name: "None", path: join(folder, "no-browser") };
		await expect(runMirror(site.getUrl("/"), outputDir, { browser })).rejects.toThrow();
		expect(await listFiles(folder)).toEqual([]);
		await expect(runMirror("nonsense", outputDir)).rejects.toThrow("isn't a web address");
	});
});

describe("a mirror's folder", () => {
	it("never lets a file out through a link in it", async () => {
		await runMirror(site.getUrl("/"), folder);
		const outside = await mkdtemp(join(tmpdir(), "webspider-outside-"));
		try {
			await symlink(outside, join(hostFolder, "img"), "junction");
			site.add("/", makePage("Home", '<img src="/img/a.png">'));
			site.add("/img/a.png", PNG);

			const { manifest } = await runMirror(site.getUrl("/"), folder);

			expect(await listFiles(outside)).toEqual([]);
			expect(manifest.errors).toMatchObject([{ error: expect.stringContaining("is a link to another place") }]);
			expect(await readHostFile("index.html")).toContain(`src="${site.getUrl("/img/a.png")}"`);
		} finally {
			await rm(outside, { recursive: true, force: true });
		}
	});
});

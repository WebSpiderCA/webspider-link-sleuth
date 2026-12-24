import type { MirrorOptions } from "../types/mirror";
import type { MirrorFolder } from "./mirrorFolder";
import type { MirrorItem, PlanFindings, SavedContent } from "./mirrorPlan";

import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DownloadStore } from "./downloadStore";
import { MirrorFinisher } from "./mirrorFinisher";
import { openMirrorFolder } from "./mirrorFolder";
import { MAX_TEXT_BYTES } from "./mirrorTexts";

const SITE = "https://site.test";
const LIMITS = { maxFileBytes: 10 ** 9, maxTotalBytes: 10 ** 9 };

let root: string;
let folder: MirrorFolder;
let store: DownloadStore;

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "webspider-finisher-"));
	folder = await openMirrorFolder(root, true);
	store = new DownloadStore(folder.getWorkFolder(), LIMITS);
});

afterEach(async () => {
	await folder.close();
	await rm(root, { recursive: true, force: true });
});

type SavedItem = PlanFindings["saved"][number];

/** Save a file as the crawl does. */
async function save(
	path: string,
	body: string | Buffer,
	contentType = "text/html",
	changes: Partial<MirrorItem & Pick<SavedContent, "form">> = {},
): Promise<SavedItem> {
	const { file } = await store.save([Buffer.from(body)], null);
	const { form = "sent", ...rest } = changes;
	const item: MirrorItem = {
		url: SITE + path,
		depth: 0,
		isUsed: false,
		isCss: false,
		charset: undefined,
		isPageQueued: true,
		isOpened: contentType === "text/html",
		isRequested: false,
		result: null,
		...rest,
	};
	return { item, content: { file: file!, contentType, form, status: 200, title: "" } };
}

/** Make the findings of a crawl. */
function makeFindings(saved: SavedItem[], redirects: Record<string, string> = {}): PlanFindings {
	const pairs = Object.entries(redirects).map(([from, to]): [string, string] => [SITE + from, SITE + to]);
	return {
		saved,
		redirects: new Map(pairs),
		errors: [],
		skipped: [],
		hasMoreSkipped: false,
		isTruncated: false,
	};
}

/** Make a finisher with the program's own settings. */
function makeFinisher(options: Partial<MirrorOptions> = {}): MirrorFinisher {
	return new MirrorFinisher(folder, store, { convertLinks: true, hostFolders: false, skipExisting: false, ...options });
}

/** Read a file of the copy. */
async function read(relPath: string): Promise<string> {
	return readFile(join(root, relPath), "utf8");
}

describe("MirrorFinisher", () => {
	it("names the files, links them to each other, and moves them", async () => {
		const page = await save("/", '<a href="/old">1</a><a href="/older">2</a><link href="/style">');
		const style = await save("/style", "a { background: url(/a.png) }", "text/plain", { isCss: true });
		const picture = await save("/a.png", "PNG", "image/png");
		const redirects = { "/older": "/old", "/old": "/a.png", "/loop": "/loop2", "/loop2": "/loop" };
		const finisher = makeFinisher();
		const mirror = await finisher.prepareFiles(makeFindings([page, style, picture], redirects));

		expect(await readdir(root)).toEqual([".webspider-mirror"]);
		expect(mirror).toMatchObject({ errors: [], skipped: [], stopError: null, rewrittenFiles: 2, rewrittenLinks: 4 });
		await finisher.placeFiles(mirror);

		expect(await read("index.html")).toBe('<a href="a.png">1</a><a href="a.png">2</a><link href="style.css">');
		expect(await read("style.css")).toBe('a { background: url("a.png") }');
		expect(mirror.files.map(({ entry }) => entry)).toMatchObject([
			{ relPath: "index.html", kind: "page", size: 65, redirectedFrom: [] },
			{ relPath: "style.css", kind: "asset", contentType: "text/plain" },
			{ relPath: "a.png", kind: "asset", redirectedFrom: [`${SITE}/old`, `${SITE}/older`] },
		]);
	});

	it("leaves links as they are when asked", async () => {
		const page = await save("/", '<a href="/a.png">é</a>', "text/html; charset=utf-8");
		const finisher = makeFinisher({ convertLinks: false, hostFolders: true });
		const mirror = await finisher.prepareFiles(makeFindings([page, await save("/a.png", "PNG", "image/png")]));
		await finisher.placeFiles(mirror);
		expect(await read("site.test/index.html")).toBe('\ufeff<a href="/a.png">é</a>');
	});

	it("doesn't replace a file it didn't make, and links to the site instead", async () => {
		await writeFile(join(root, "a.png"), "mine");
		const finisher = makeFinisher();
		const saved = [await save("/", '<img src="/a.png">'), await save("/a.png", "PNG", "image/png")];
		const mirror = await finisher.prepareFiles(makeFindings(saved));
		await finisher.placeFiles(mirror);

		expect(await read("a.png")).toBe("mine");
		expect(await read("index.html")).toBe(`<img src="${SITE}/a.png">`);
		expect(mirror.errors).toMatchObject([{ url: `${SITE}/a.png`, result: "failed", status: 200 }]);
	});

	it("keeps a file that is there when asked, and links to it", async () => {
		await writeFile(join(root, "a.png"), "mine");
		const finisher = makeFinisher({ skipExisting: true });
		const saved = [await save("/", '<img src="/a.png">'), await save("/a.png", "PNG", "image/png")];
		const mirror = await finisher.prepareFiles(makeFindings(saved));
		await finisher.placeFiles(mirror);

		expect(await read("a.png")).toBe("mine");
		expect(await read("index.html")).toBe('<img src="a.png">');
		expect(mirror.files[1].entry).toMatchObject({ size: 4, hash: null });
	});

	it("never takes the names of the mirror's own files", async () => {
		const finisher = makeFinisher();
		const saved = [
			await save("/mirror.json", "{}", "application/json"),
			await save("/.webspider-mirror/x", "x", "x/y"),
		];
		const mirror = await finisher.prepareFiles(makeFindings(saved));
		await finisher.placeFiles(mirror);
		expect(mirror.files.map(({ entry }) => entry.relPath)).toEqual(["_mirror.json", "_.webspider-mirror/x.bin"]);
	});

	it("saves a very large page without changing its links, and says so", async () => {
		const large = Buffer.concat([Buffer.from('<a href="/">é</a>'), Buffer.alloc(MAX_TEXT_BYTES, " ")]);
		const finisher = makeFinisher();
		const saved = [
			await save("/sent", large),
			await save("/shown", large, "text/html; charset=utf-8", { form: "shown" }),
		];
		const mirror = await finisher.prepareFiles(makeFindings(saved));
		await finisher.placeFiles(mirror);
		const [sent, shown] = mirror.files.map(({ entry }) => entry);
		expect(sent).toMatchObject({ size: large.length, note: expect.stringContaining("too large") });
		// With its mark: Chrome wrote it in UTF-8.
		expect(shown).toMatchObject({ size: large.length + 3, note: expect.stringContaining("too large") });
	});

	it("stops preparing when the disk fails, and says what is missing", async () => {
		const saved = [
			await save("/a.png", "PNG", "image/png"),
			await save("/", "é"),
			await save("/b.png", "PNG", "image/png"),
		];
		await rm(saved[1].content.file.path);
		const mirror = await makeFinisher().prepareFiles(makeFindings(saved));
		expect(mirror.stopError).toMatch(/can't be read \(ENOENT\)/);
		expect(mirror.files.map(({ entry }) => entry.relPath)).toEqual(["a.png"]);
		expect(mirror.skipped.map(({ reason }) => reason)).toEqual(["stopped", "stopped"]);
	});

	it("records a file that can't be moved, and goes on", async () => {
		const saved = [await save("/a.png", "PNG", "image/png"), await save("/b.png", "PNG", "image/png")];
		const finisher = makeFinisher();
		const mirror = await finisher.prepareFiles(makeFindings(saved));
		await rm(saved[0].content.file.path);
		await finisher.placeFiles(mirror);
		expect(mirror.errors).toMatchObject([{ url: `${SITE}/a.png`, error: "'a.png' can't be written (ENOENT)." }]);
		expect(mirror.files.map(({ entry }) => entry.relPath)).toEqual(["b.png"]);
	});
});

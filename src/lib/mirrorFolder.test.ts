import type { MirrorManifest } from "../types/mirror";
import type { MirrorFolder } from "./mirrorFolder";

import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getOldFiles, openMirrorFolder } from "./mirrorFolder";

/** More than any system gives a process. */
const NO_PID = 2 ** 31 - 1;

let parent: string;
let root: string;
let opened: MirrorFolder[];

beforeEach(async () => {
	parent = await mkdtemp(join(tmpdir(), "webspider-folder-"));
	root = join(parent, "copy");
	opened = [];
});

afterEach(async () => {
	for (const folder of opened) await folder.close();
	await rm(parent, { recursive: true, force: true });
});

/** Open the folder, and close it after the test. */
async function openFolder(skipExisting = false): Promise<MirrorFolder> {
	const folder = await openMirrorFolder(root, skipExisting);
	opened.push(folder);
	return folder;
}

/** Get the SHA-256 of a text. */
function hash(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

/** Put files and a mirror.json that lists some of them in the folder. */
async function addMirror(files: Record<string, string>, listed: Record<string, string>): Promise<void> {
	await mkdir(root, { recursive: true });
	for (const [name, text] of Object.entries(files)) await writeFile(join(root, name), text);
	const entries = Object.entries(listed).map(([relPath, text]) => ({ relPath, hash: hash(text) }));
	const manifest = { tool: "webspider", mode: "mirror", state: "finished", entries, oldFiles: [] };
	await writeFile(join(root, "mirror.json"), JSON.stringify(manifest));
}

/** Make a file in the work folder and move it to a place. */
async function place(folder: MirrorFolder, relPath: string, text: string): Promise<void> {
	const path = join(folder.getWorkFolder(), "1.tmp");
	await writeFile(path, text);
	await folder.place({ path, size: text.length, hash: hash(text) }, relPath);
}

describe("openMirrorFolder", () => {
	it("makes a folder, and removes it again when nothing was saved", async () => {
		const folder = await openFolder();
		expect(folder.getPrevious()).toBeNull();
		expect(await readdir(root)).toEqual([".webspider-mirror"]);
		await folder.close();
		expect(await readdir(parent)).toEqual([]);
	});

	it("takes an empty folder that was there, and leaves it", async () => {
		await mkdir(root);
		await writeFile(join(root, "Thumbs.db"), "");
		await (await openFolder()).close();
		expect(await readdir(root)).toEqual(["Thumbs.db"]);
	});

	it("refuses a folder with other files, unless they are to stay", async () => {
		await mkdir(root);
		await writeFile(join(root, "letter.txt"), "mine");
		await expect(openFolder()).rejects.toThrow("didn't make");
		expect(await readdir(root)).toEqual(["letter.txt"]);
		await expect(openFolder(true)).resolves.toBeDefined();
	});

	it("refuses a mirror.json that isn't a mirror's, always", async () => {
		await mkdir(root);
		await writeFile(join(root, "mirror.json"), '{"telescope": 1}');
		await expect(openFolder(true)).rejects.toThrow("isn't a mirror's list");
		expect(await readFile(join(root, "mirror.json"), "utf8")).toBe('{"telescope": 1}');
	});

	it("refuses a file in place of the folder", async () => {
		await writeFile(root, "x");
		await expect(openFolder()).rejects.toThrow("Can't make the folder");
	});

	it("lets one mirror in at a time, and cleans up after one whose program is gone", async () => {
		const first = await openFolder();
		await expect(openMirrorFolder(root, false)).rejects.toThrow("Another mirror is being saved");
		await writeFile(join(first.getWorkFolder(), "owner.json"), JSON.stringify({ tool: "webspider", pid: NO_PID }));
		await writeFile(join(first.getWorkFolder(), "7.tmp"), "half");
		const second = await openFolder();
		expect(await readdir(second.getWorkFolder())).toEqual(["owner.json"]);
	});

	it("leaves a work folder alone that it doesn't know", async () => {
		await mkdir(join(root, ".webspider-mirror"), { recursive: true });
		await writeFile(join(root, ".webspider-mirror", "mine.txt"), "mine");
		await expect(openFolder()).rejects.toThrow("delete");
		expect(await readdir(join(root, ".webspider-mirror"))).toEqual(["mine.txt"]);
	});
});

describe("MirrorFolder", () => {
	it("tells its own files from others and from changed ones", async () => {
		await addMirror({ "a.html": "A", "b.html": "changed", "c.html": "C" }, { "a.html": "A", "b.html": "B" });
		const folder = await openFolder();
		expect(await folder.checkPlace("a.html")).toEqual({ type: "file", ownHash: hash("A"), size: 1 });
		expect(await folder.checkPlace("b.html")).toEqual({ type: "file", ownHash: null, size: 7 });
		expect(await folder.checkPlace("c.html")).toEqual({ type: "file", ownHash: null, size: 1 });
		expect(await folder.checkPlace("d/e.html")).toEqual({ type: "free" });
	});

	it("moves files to their places, and replaces only its own", async () => {
		await addMirror({ "a.html": "A", "b.html": "mine" }, { "a.html": "A" });
		const folder = await openFolder();
		await place(folder, "a.html", "new A");
		await place(folder, "x/y/z.html", "deep");
		await place(folder, "x/y/w.html", "deep too");
		await expect(place(folder, "b.html", "new B")).rejects.toThrow("didn't make");
		expect(await readFile(join(root, "a.html"), "utf8")).toBe("new A");
		expect(await readFile(join(root, "b.html"), "utf8")).toBe("mine");
		expect(await readFile(join(root, "x", "y", "z.html"), "utf8")).toBe("deep");
	});

	it("doesn't write through links, over folders, or below files", async () => {
		const outside = join(parent, "outside");
		await mkdir(outside);
		await addMirror({ file: "x" }, { file: "x" });
		await symlink(outside, join(root, "link"), "junction");
		const folder = await openFolder();
		await mkdir(join(root, "folder.html"));

		await expect(place(folder, "link/a.html", "A")).rejects.toThrow("is a link to another place");
		await expect(place(folder, "link", "A")).rejects.toThrow("is a link or a folder");
		await expect(place(folder, "folder.html", "A")).rejects.toThrow("is a link or a folder");
		await expect(place(folder, "file/a.html", "A")).rejects.toThrow("a folder is needed there");
		await expect(place(folder, "../a.html", "A")).rejects.toThrow("outside");
		expect(await readdir(outside)).toEqual([]);
		expect((await readdir(parent)).sort()).toEqual(["copy", "outside"]);
	});

	it("names no full path in an error, which goes into mirror.json", async () => {
		const folder = await openFolder();
		// No system takes this name, so Node refuses to look at it.
		await expect(folder.checkPlace("a\0.html")).rejects.toThrow(
			/^'a\0\.html' can't be read \(ERR_INVALID_ARG_VALUE\)\.$/,
		);
		await expect(place(folder, "a\0.html", "A")).rejects.toThrow(/^'a\0\.html' can't be read/);
	});

	it("leaves no half-written mirror.json among the site's files", async () => {
		const folder = await openFolder();
		await mkdir(join(folder.getManifestPath(), "x"), { recursive: true });
		await expect(folder.writeManifest({} as MirrorManifest)).rejects.toThrow(/^Can't write '.*mirror\.json'/);
		expect((await readdir(root)).sort()).toEqual([".webspider-mirror", "mirror.json"]);
	});

	it("takes an output folder that is a link itself", async () => {
		const real = join(parent, "real");
		await mkdir(real);
		await symlink(real, root, "junction");
		await place(await openFolder(), "a.html", "A");
		expect(await readFile(join(real, "a.html"), "utf8")).toBe("A");
	});
});

describe("getOldFiles", () => {
	it("gives the files that weren't saved again, each once", () => {
		const files = ["a.html", "B.html", "c.html", "c.html"].map((relPath) => ({ relPath, hash: "1" }));
		expect(getOldFiles({ isFinished: true, files }, ["a.html", "b.html"])).toEqual([{ relPath: "c.html", hash: "1" }]);
		expect(getOldFiles(null, [])).toEqual([]);
	});
});

import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { checkFileWritable, writeFiles } from "./safeFile";

let dir: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "webspider-files-"));
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

/**
 * Give some text, then fail, as a full disk or a bug would.
 * @return The text
 */
function* failHalfway(): Generator<string> {
	yield "x".repeat(1_000_000);
	throw new Error("broke halfway");
}

describe("writeFiles", () => {
	it("writes new files and replaces old ones", async () => {
		await writeFile(join(dir, "old.txt"), "a much longer old text");
		await writeFiles([
			{ path: join(dir, "old.txt"), content: ["n", "é", "w"] },
			{ path: join(dir, "empty.txt"), content: [] },
		]);
		expect(await readFile(join(dir, "old.txt"), "utf8")).toBe("néw");
		expect(await readFile(join(dir, "empty.txt"), "utf8")).toBe("");
		expect((await readdir(dir)).sort()).toEqual(["empty.txt", "old.txt"]);
	});

	it("writes more than fits in one write", async () => {
		const pieces = Array.from({ length: 100_000 }, (_item, i) => `${i}\n`);
		await writeFiles([{ path: join(dir, "a.txt"), content: pieces }]);
		expect(await readFile(join(dir, "a.txt"), "utf8")).toBe(pieces.join(""));
	});

	it("keeps the old file when writing the new one fails, and still writes the others", async () => {
		await writeFile(join(dir, "a.txt"), "old");
		const written = writeFiles([
			{ path: join(dir, "a.txt"), content: failHalfway() },
			{ path: join(dir, "b.txt"), content: ["new"] },
		]);
		await expect(written).rejects.toThrow(/^Can't write 1 of 2 files\..*a\.txt.*broke halfway/);
		expect(await readFile(join(dir, "a.txt"), "utf8")).toBe("old");
		expect(await readFile(join(dir, "b.txt"), "utf8")).toBe("new");
		expect((await readdir(dir)).sort()).toEqual(["a.txt", "b.txt"]);
	});

	it("names a file that can't be replaced, and leaves nothing behind", async () => {
		await mkdir(join(dir, "a.txt", "inside"), { recursive: true });
		const written = writeFiles([
			{ path: join(dir, "a.txt"), content: ["new"] },
			{ path: join(dir, "b.txt"), content: ["new"] },
		]);
		await expect(written).rejects.toThrow("a.txt");
		expect((await readdir(dir)).sort()).toEqual(["a.txt", "b.txt"]);
	});
});

describe("checkFileWritable", () => {
	it("accepts a new and an existing file, and changes neither", async () => {
		await writeFile(join(dir, "a.txt"), "old");
		await checkFileWritable(join(dir, "a.txt"));
		await checkFileWritable(join(dir, "b.txt"));
		expect(await readdir(dir)).toEqual(["a.txt"]);
		expect(await readFile(join(dir, "a.txt"), "utf8")).toBe("old");
	});

	it("refuses a folder with the file's name, and a folder that isn't there", async () => {
		await mkdir(join(dir, "a.txt"));
		await expect(checkFileWritable(join(dir, "a.txt"))).rejects.toThrow("a.txt");
		await expect(checkFileWritable(join(dir, "missing", "b.txt"))).rejects.toThrow("b.txt");
	});

	// An administrator on Linux may write to any file.
	it.skipIf(process.getuid?.() === 0)("refuses a file that may not be changed", async () => {
		await writeFile(join(dir, "a.txt"), "old");
		await chmod(join(dir, "a.txt"), 0o444);
		await expect(checkFileWritable(join(dir, "a.txt"))).rejects.toThrow(/a\.txt.*may not be allowed/);
		await chmod(join(dir, "a.txt"), 0o666);
	});
});

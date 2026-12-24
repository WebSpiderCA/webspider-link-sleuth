import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DownloadStore, StoreError } from "./downloadStore";

const LIMITS = { maxFileBytes: 100, maxTotalBytes: 250 };

let folder: string;

beforeEach(async () => {
	folder = await mkdtemp(join(tmpdir(), "webspider-store-"));
});

afterEach(async () => {
	await rm(folder, { recursive: true, force: true });
});

/** Make a body of pieces with so many bytes each. */
function makeBody(...sizes: number[]): Uint8Array[] {
	return sizes.map((size) => Buffer.alloc(size, "x"));
}

describe("DownloadStore", () => {
	it("saves a body as it comes, with its size and hash", async () => {
		const store = new DownloadStore(folder, LIMITS);
		const { file } = await store.save(makeBody(30, 40), 70);
		const content = Buffer.alloc(70, "x");
		expect(file).toMatchObject({ size: 70, hash: createHash("sha256").update(content).digest("hex") });
		expect(await readFile(file!.path)).toEqual(content);
		expect(Buffer.from(await store.read(file!))).toEqual(content);
	});

	it("saves an empty body", async () => {
		const result = await new DownloadStore(folder, LIMITS).save([], 0);
		expect(result.file?.size).toBe(0);
	});

	it("keeps nothing of a body with fewer or more bytes than it should have", async () => {
		const store = new DownloadStore(folder, LIMITS);
		expect(await store.save(makeBody(10), 50)).toEqual({
			file: null,
			problem: "broken",
			detail: "10 bytes came instead of 50",
		});
		expect((await store.save(makeBody(60), 50)).file).toBeNull();
		expect(await readdir(folder)).toEqual([]);
	});

	it("keeps nothing of a body that breaks off, and gives its error", async () => {
		const store = new DownloadStore(folder, LIMITS);
		const error = Object.assign(new Error("gone"), { code: "ECONNRESET" });
		const body = async function* (): AsyncGenerator<Uint8Array> {
			yield Buffer.alloc(90);
			throw error;
		};
		for (let i = 0; i < 5; i++) await expect(store.save(body(), null)).rejects.toBe(error);
		expect(await readdir(folder)).toEqual([]);
		// Its bytes don't count for the total.
		expect((await store.save(makeBody(90), null)).file?.size).toBe(90);
	});

	it("stops at the largest size for a file, whether the length is known or not", async () => {
		const store = new DownloadStore(folder, LIMITS);
		let pieces = 0;
		const body = function* (): Generator<Uint8Array> {
			for (;;) {
				pieces++;
				yield Buffer.alloc(60);
			}
		};
		expect(await store.save(body(), null)).toMatchObject({ problem: "max-size", detail: "Larger than 100 B" });
		expect(pieces).toBe(2);
		expect(await store.save(body(), 101)).toMatchObject({ problem: "max-size" });
		expect(pieces).toBe(2);
		expect(store.isFull()).toBe(false);
		expect(await readdir(folder)).toEqual([]);
	});

	it("is full once a file passes the total", async () => {
		const store = new DownloadStore(folder, LIMITS);
		await store.save(makeBody(100), 100);
		const second = await store.save(makeBody(100), null);
		expect(store.isFull()).toBe(false);
		expect(await store.save(makeBody(40, 40), null)).toMatchObject({ problem: "max-total-size" });
		expect(store.isFull()).toBe(true);
		expect(await readdir(folder)).toHaveLength(2);

		const other = new DownloadStore(folder, { ...LIMITS, maxTotalBytes: 50 });
		expect(await other.save(makeBody(60), 60)).toMatchObject({ problem: "max-total-size" });
		await store.discard(second.file!);
		expect((await store.save(makeBody(80), 80)).file?.size).toBe(80);
	});

	it("gives up a body of unknown length that doesn't end", async () => {
		const store = new DownloadStore(folder, { ...LIMITS, endlessLimitMs: 20 });
		const body = async function* (): AsyncGenerator<Uint8Array> {
			for (;;) {
				await new Promise((resolve) => setTimeout(resolve, 15));
				yield Buffer.alloc(1);
			}
		};
		const result = await store.save(body(), null);
		expect(result).toMatchObject({ problem: "broken", detail: expect.stringContaining("didn't end within 20ms") });
	});

	it("rejects with a StoreError when the disk is full, and removes the file", async () => {
		const full = Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
		const closed: string[] = [];
		const store = new DownloadStore(folder, {
			...LIMITS,
			openFile: async (path) => ({
				writeFile: () => Promise.reject(full),
				close: async () => void closed.push(path),
			}),
		});
		const saving = store.save(makeBody(10), 10);
		await expect(saving).rejects.toBeInstanceOf(StoreError);
		// Without the folder's path.
		await expect(saving).rejects.toThrow(/^A temporary file can't be written \(ENOSPC\)\. The disk is full\.$/);
		await expect(store.saveBytes(Buffer.from("x"))).rejects.toBeInstanceOf(StoreError);
		expect(closed).toHaveLength(2);
	});

	it("rejects when closing the file fails", async () => {
		const store = new DownloadStore(folder, {
			...LIMITS,
			openFile: async () => ({ writeFile: async () => {}, close: () => Promise.reject(new Error("late")) }),
		});
		await expect(store.save(makeBody(10), 10)).rejects.toBeInstanceOf(StoreError);
	});

	it("saves what the program made whatever the limits", async () => {
		const store = new DownloadStore(folder, { maxFileBytes: 1, maxTotalBytes: 1 });
		const file = await store.saveBytes(Buffer.from("hello"));
		expect(await readFile(file.path, "utf8")).toBe("hello");
		expect(store.isFull()).toBe(false);
	});
});

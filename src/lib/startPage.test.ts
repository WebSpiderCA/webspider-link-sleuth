import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { StartPage } from "./startPage";

const ADDRESS = "http://127.0.0.1:5000/#start=a-b_c";

let dir: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "webspider-start-"));
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

describe("StartPage", () => {
	it("keeps the code out of the browser's arguments where other users can read them", async () => {
		for (const platform of ["linux", "darwin"] as const) {
			const open = vi.fn((_address: string) => Promise.resolve());
			const page = new StartPage(dir, "start-5000", open, platform);
			await page.show(ADDRESS);

			const [opened] = open.mock.calls[0];
			expect(opened).toMatch(/^file:\/\/\/.*\/start-5000\.html$/);
			expect(await readFile(fileURLToPath(opened), "utf8")).toContain(`content="0; url=${ADDRESS}"`);
			await page.remove();
			expect(await readdir(dir)).toEqual([]);
		}
	});

	it.skipIf(process.platform === "win32")("makes a file that only the user can read, whatever was there", async () => {
		await writeFile(join(dir, "start.html"), "old", { mode: 0o666 });
		await new StartPage(dir, "start", () => Promise.resolve(), "linux").show(ADDRESS);

		expect((await stat(join(dir, "start.html"))).mode & 0o777).toBe(0o600);
		expect(await readFile(join(dir, "start.html"), "utf8")).not.toContain("old");
	});

	it("gives the address itself on Windows, and writes nothing", async () => {
		const open = vi.fn(() => Promise.resolve());
		const page = new StartPage(dir, "start", open, "win32");
		await page.show(ADDRESS);
		await page.remove();

		expect(open).toHaveBeenCalledExactlyOnceWith(ADDRESS);
		expect(await readdir(dir)).toEqual([]);
	});

	it("says so when no browser can be started", async () => {
		const page = new StartPage(dir, "start", () => Promise.reject(new Error("no browser")), "linux");
		await expect(page.show(ADDRESS)).rejects.toThrow("no browser");
	});
});

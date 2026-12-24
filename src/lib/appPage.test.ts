import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { loadPageFiles } from "./appPage";

// What is sent, and with which headers, is tested in appServer.test.ts.

let pageDir: string;

beforeEach(async () => {
	pageDir = await mkdtemp(join(tmpdir(), "webspider-page-"));
	await mkdir(join(pageDir, "assets"));
	for (const name of ["index.html", "app.css", "app.js", "app.ts", "assets/icon.svg", "assets/notes.txt"]) {
		await writeFile(join(pageDir, name), name);
	}
});

afterEach(async () => {
	await rm(pageDir, { recursive: true, force: true });
});

describe("loadPageFiles", () => {
	it("has the page's files and pictures, and nothing else that is in the folders", async () => {
		await writeFile(join(pageDir, "assets/favicon.ico"), "icon");
		const files = await loadPageFiles(pageDir);

		expect([...files.keys()].sort()).toEqual([
			"/",
			"/app.css",
			"/app.js",
			"/assets/favicon.ico",
			"/assets/icon.svg",
			"/favicon.ico",
		]);
		expect(files.get("/")?.body.toString()).toBe("index.html");
		expect(files.get("/assets/icon.svg")?.type).toBe("image/svg+xml");
	});

	it("fails when a part of the page is missing, and says what to do", async () => {
		for (const name of ["app.css", "assets"]) {
			await rm(join(pageDir, name), { recursive: true });
			await expect(loadPageFiles(pageDir)).rejects.toThrow(
				/^The app's page can't be read: .*Install the program again\.$/,
			);
		}
	});
});

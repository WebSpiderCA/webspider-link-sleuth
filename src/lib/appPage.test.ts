import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { loadPageFiles } from "./appPage";

// What is sent, and with which headers, is tested in appServer.test.ts. The small page runs in test/e2e/app.test.ts.

const ASSETS_DIR = fileURLToPath(new URL("../../assets", import.meta.url));

let pageDir: string;

beforeEach(async () => {
	pageDir = await mkdtemp(join(tmpdir(), "webspider-page-"));
});

afterEach(async () => {
	await rm(pageDir, { recursive: true, force: true });
});

describe("loadPageFiles", () => {
	it("has the page's files and pictures, and nothing else that is in the folders", async () => {
		for (const name of ["index.html", "app.css", "app.js", "app.ts"]) await writeFile(join(pageDir, name), name);
		const files = await loadPageFiles({ pageDir, assetsDir: ASSETS_DIR });

		const names = [...files.keys()].filter((path) => !path.startsWith("/assets/"));
		expect(names).toEqual(["/", "/app.css", "/app.js", "/favicon.ico"]);
		expect(files.get("/")?.body.toString()).toBe("index.html");
		expect(files.get("/assets/icon-light.svg")?.type).toBe("image/svg+xml");
	});

	it("has a small page of its own until there is another", async () => {
		await writeFile(join(pageDir, "app.js"), "old");
		const files = await loadPageFiles({ pageDir, assetsDir: ASSETS_DIR });

		expect(files.get("/")?.body.toString()).toContain("<h1>WebSpider Link Sleuth</h1>");
		expect(files.get("/app.js")?.body.toString()).toMatch(/^\(function runPlaceholder\(\)/);
	});

	it("fails when the pictures aren't there: the app isn't installed properly then", async () => {
		await expect(loadPageFiles({ pageDir, assetsDir: join(pageDir, "nothing") })).rejects.toThrow("ENOENT");
	});
});

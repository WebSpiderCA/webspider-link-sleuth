import type { CrawlSession } from "./crawlSession";
import type { MirrorFindings } from "./siteMirror";

import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LOGGER, runMirror } from "../../test/fixtures/mirrorRun";
import { startCrawl } from "./crawlSession";
import { MirrorFinisher } from "./mirrorFinisher";
import { SiteMirror } from "./siteMirror";

vi.mock("./crawlSession", () => ({ startCrawl: vi.fn(() => Promise.reject(new Error("no browser"))) }));

// Whole mirrors are tested in test/e2e/mirror.test.ts and test/e2e/mirrorAgain.test.ts.

const START = "https://site.test/";

let parent: string;

beforeEach(async () => {
	vi.clearAllMocks();
	parent = await mkdtemp(join(tmpdir(), "webspider-processor-"));
});

afterEach(async () => {
	vi.restoreAllMocks();
	await rm(parent, { recursive: true, force: true });
});

describe("MirrorProcessor", () => {
	it("checks the settings before it makes anything", async () => {
		await expect(runMirror("site.test", join(parent, "copy"))).rejects.toThrow("isn't a web address");
		await expect(runMirror(START, join(parent, "copy"), { include: [""] })).rejects.toThrow();
		expect(await readdir(parent)).toEqual([]);
	});

	it("checks the folder before it starts the browser", async () => {
		await mkdir(join(parent, "copy"));
		await writeFile(join(parent, "copy", "letter.txt"), "mine");
		await expect(runMirror(START, join(parent, "copy"))).rejects.toThrow("didn't make");
		expect(startCrawl).not.toHaveBeenCalled();
	});

	it("leaves no folder behind when the browser doesn't start", async () => {
		await expect(runMirror(START, join(parent, "copy"))).rejects.toThrow("no browser");
		expect(await readdir(parent)).toEqual([]);
	});

	it("logs that the disk failed also when mirror.json can't be written after that", async () => {
		vi.mocked(startCrawl).mockResolvedValueOnce({ close: async () => {} } as CrawlSession);
		const findings = { saved: [], errors: [], skipped: [], redirects: new Map(), stopReason: null, stopError: null };
		vi.spyOn(SiteMirror.prototype, "runCrawl").mockResolvedValue(findings as unknown as MirrorFindings);
		const mirror = { files: [], savedPaths: new Map(), errors: [], skipped: [], stopError: "Disk full." };
		vi.spyOn(MirrorFinisher.prototype, "prepareFiles").mockResolvedValue(mirror);
		vi.spyOn(MirrorFinisher.prototype, "placeFiles").mockRejectedValue(new Error("mirror.json can't be written"));

		await expect(runMirror(START, join(parent, "copy"))).rejects.toThrow("mirror.json can't be written");
		expect(LOGGER.error).toHaveBeenCalledExactlyOnceWith("ERROR: Disk full. The mirror is incomplete.");
	});
});

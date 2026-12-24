import type { CheckOptions } from "../types/crawl";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BrowserClient } from "./browserClient";
import { CheckProcessor } from "./checkProcessor";

// Whole checks are tested in test/e2e/check.test.ts.

const LOGGER = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };

let folder: string;

beforeEach(() => {
	folder = mkdtempSync(join(tmpdir(), "webspider-test-"));
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(folder, { recursive: true, force: true });
});

/** Run a check that ends before it has a browser. */
function run(changes: Partial<CheckOptions>): Promise<unknown> {
	const options = {
		startUrls: ["https://site.test/"],
		include: [],
		exclude: [],
		headers: {},
		cookies: [],
		browser: { name: "None", path: "/no/such/browser" },
		outputDir: join(folder, "report"),
		...changes,
	} as unknown as CheckOptions;
	return new CheckProcessor(LOGGER, options).runCheckAction();
}

describe("CheckProcessor", () => {
	it("starts nothing when a setting is wrong", async () => {
		const launch = vi.spyOn(BrowserClient.prototype, "launch");

		await expect(run({ startUrls: ["nowhere"] })).rejects.toThrow("isn't a web address");
		await expect(run({ exclude: [""] })).rejects.toThrow("filter pattern is empty");
		expect(existsSync(join(folder, "report"))).toBe(false);
		expect(launch).not.toHaveBeenCalled();
	});

	it("starts nothing when the report can't be written: that is found out before the crawl", async () => {
		const launch = vi.spyOn(BrowserClient.prototype, "launch");
		writeFileSync(join(folder, "file"), "");

		await expect(run({ outputDir: join(folder, "file") })).rejects.toThrow("Can't make the folder");
		expect(launch).not.toHaveBeenCalled();
	});

	it("writes no report when the browser doesn't start", async () => {
		await expect(run({})).rejects.toThrow("didn't start");
		expect(existsSync(join(folder, "report", "report.json"))).toBe(false);
	});
});

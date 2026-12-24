import type { CheckOutcome } from "./checkProcessor";
import type { JobExtras } from "./jobRunner";
import type { MirrorOutcome } from "../types/mirror";

import { afterEach, describe, expect, it, vi } from "vitest";

import { makePlan } from "../../test/fixtures/fakeJobs";
import { makeFindings } from "../../test/fixtures/sampleFindings";
import { buildCheckReport } from "./checkReport";
import { CheckProcessor } from "./checkProcessor";
import { runJob } from "./jobRunner";
import { MirrorProcessor } from "./mirrorProcessor";

// Whole jobs are run in test/e2e/app.test.ts.

const EXTRAS: JobExtras = {
	logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
	signal: new AbortController().signal,
	onEvent: vi.fn(),
	hideSecrets: (text) => text,
};

afterEach(() => {
	vi.restoreAllMocks();
});

/** Make what a mirror gives. */
function makeOutcome(changes: Partial<MirrorOutcome>, pages = 0): MirrorOutcome {
	const manifest = { summary: { pages }, entries: [], errors: [], skipped: [], stopReason: null, stopError: null };
	return { manifest, manifestPath: "", homePath: null, isOldCopyKept: false, ...changes } as unknown as MirrorOutcome;
}

describe("runJob", () => {
	it("runs a check, and names the report's files without their folder", async () => {
		const names = { html: "report.html", json: "report.json", csv: "urls.csv", broken: "broken.txt" };
		const paths = Object.fromEntries(Object.entries(names).map(([key, name]) => [key, `/out/${name}`]));
		vi.spyOn(CheckProcessor.prototype, "runCheckAction").mockResolvedValue({
			report: buildCheckReport(makeFindings({ stopReason: "failed", stopError: "The browser is gone" })),
			files: { ...paths, sitemap: "/out/sitemap.xml", moreSitemaps: ["/out/sitemap-1.xml"] },
		} as unknown as CheckOutcome);

		expect(await runJob(makePlan(), EXTRAS)).toMatchObject({
			result: { mode: "check" },
			stopReason: "failed",
			stopError: "The browser is gone",
			fileNames: ["report.html", "urls.csv", "broken.txt", "sitemap.xml", "sitemap-1.xml", "report.json"],
			hasPage: true,
		});
	});

	it("knows whether a mirror has a page to open", async () => {
		const run = vi.spyOn(MirrorProcessor.prototype, "runMirrorAction");
		const plan = makePlan({ mode: "mirror" });
		const hasPage = async (outcome: MirrorOutcome): Promise<boolean> => {
			run.mockResolvedValueOnce(outcome);
			return (await runJob(plan, EXTRAS)).hasPage;
		};
		expect(await hasPage(makeOutcome({ homePath: "/out/index.html" }, 1))).toBe(true);
		expect(await hasPage(makeOutcome({}, 1))).toBe(true);
		expect(await hasPage(makeOutcome({ isOldCopyKept: true }))).toBe(true);
		expect(await hasPage(makeOutcome({}))).toBe(false);
	});
});

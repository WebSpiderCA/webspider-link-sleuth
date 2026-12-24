import { describe, expect, it } from "vitest";

import {
	makeCheckResult,
	makeJobView,
	makeList,
	makeMirrorResult,
	makeResultUrl,
} from "../../test/fixtures/appResults";
import { Announcer } from "./announcer";
import {
	getCheckVerdict,
	getJobTitle,
	getMirrorNotes,
	getMirrorVerdict,
	getPhaseText,
	getProgressText,
	getTimeText,
} from "./jobTexts";
import { describeProblem, describeSkipReason } from "./problemTexts";
import { getAnchorRepairs, getInvalidRepairs, getUrlRepairs } from "./repairs";

describe("the words for a job", () => {
	it("names it after its sites", () => {
		expect(getJobTitle(makeJobView())).toBe("Link check of site.test");
		const startUrls = ["https://site.test/shop/", "https://b.test/", "not an address"];
		expect(getJobTitle(makeJobView({ mode: "mirror", startUrls }))).toBe("Copy of site.test/shop/ and 2 more");
	});

	it("says what it does and how far it is", () => {
		expect(getPhaseText(makeJobView())).toBe("Checking links");
		expect(getPhaseText(makeJobView({ status: "queued", phase: null }))).toBe("Waiting for its turn");
		const progress = { found: 1200, finished: 1, broken: 2, blocked: 3, pagesRead: 1 };
		expect(getProgressText(makeJobView({ progress }))).toBe("1 of 1,200 addresses done, 2 broken, 3 blocked");
	});

	it("says how long it takes in whole seconds", () => {
		const job = makeJobView();
		const start = Date.parse(job.startedAt ?? "");
		expect(getTimeText(job, start + 5400)).toMatch(/, running for 5s$/);
		expect(getTimeText(job, start - 5000)).toMatch(/less than a second$/);
		expect(getTimeText({ ...job, endedAt: "2026-01-02T03:06:10.000Z" }, 0)).toMatch(/, took 2m 5s$/);
		expect(getTimeText({ ...job, startedAt: null }, start)).not.toContain("running");
	});
});

describe("getCheckVerdict", () => {
	const broken = makeList([makeResultUrl("https://site.test/x")]);
	it("counts repairs, and never calls a partial or blocked result good", () => {
		expect(getCheckVerdict(makeCheckResult())).toEqual({ text: "No broken links found.", tone: "good" });
		expect(getCheckVerdict(makeCheckResult({ broken })).text).toBe("1 link needs repair.");
		expect(getCheckVerdict(makeCheckResult({ broken, partialReasons: ["Why."] })).text).toContain("so far");
		expect(getCheckVerdict(makeCheckResult({ partialReasons: ["Why."] })).tone).toBe("warn");
		expect(getCheckVerdict(makeCheckResult({ blocked: broken })).tone).toBe("warn");
		expect(getCheckVerdict(makeCheckResult({}, { ok: 0 })).text).toBe("No page could be checked.");
	});

	it("says that no page was read, but not of a file that works", () => {
		const none = { ok: 1, redirect: 1, pagesCrawled: 0, assetsChecked: 0 };
		expect(getCheckVerdict(makeCheckResult({}, none)).text).toBe("No page could be checked.");
		expect(getCheckVerdict(makeCheckResult({ partialReasons: ["Why."] }, none)).text).toBe("No page could be checked.");
		expect(getCheckVerdict(makeCheckResult({}, { ...none, assetsChecked: 1 })).text).toBe("No broken links found.");
	});
});

describe("getMirrorVerdict", () => {
	it("says what was saved, and what isn't whole", () => {
		expect(getMirrorVerdict(makeMirrorResult())).toEqual({
			text: "12 pages and 40 files saved, 3.10 MB.",
			tone: "good",
		});
		expect(getMirrorVerdict(makeMirrorResult({}, { pages: 0, assets: 0 })).tone).toBe("bad");
		expect(getMirrorVerdict(makeMirrorResult({ stopReason: "cancelled" })).text).toContain("isn't complete");
		const kept = makeMirrorResult({ isOldCopyKept: true, stopReason: "failed", stopError: "Oh." }, { truncated: true });
		expect(getMirrorVerdict(kept).text).toContain("still there, unchanged");
		expect(getMirrorNotes(kept)).toHaveLength(3);
	});
});

describe("the words for problems", () => {
	it("explains numbers, and leaves sentences as they are", () => {
		expect(describeProblem("HTTP 404")).toBe("Page not found (404)");
		expect(describeProblem("HTTP 503")).toBe("The site has an error of its own (503)");
		expect(describeProblem("HTTP 418")).toBe("The site refused the request (418)");
		expect(describeProblem("There is no such host")).toBe("There is no such host");
		expect(describeProblem("")).not.toBe("");
		expect(describeSkipReason("depth")).toBe("More clicks away than you allowed");
		expect(describeSkipReason("new-reason" as never)).toBe("new-reason");
	});
});

describe("the repairs", () => {
	it("has one for each address, with its places", () => {
		const [repair] = getUrlRepairs([makeResultUrl("https://site.test/x", { referrerCount: 12 })]);
		expect(repair).toMatchObject({ problem: "Page not found (404)", morePlaces: 11 });
		expect(repair.places).toEqual([{ address: "https://site.test/", text: "A link" }]);
	});

	it("groups links to the same missing part, and mistyped addresses that are the same", () => {
		const links = ["/1 a", "/2 b", "/3 a"].map((link) => link.split(" "));
		const brokenAnchors = makeList(
			links.map(([from, fragment]) => ({ from, to: "https://site.test/p", fragment, text: "" })),
		);
		const repairs = getAnchorRepairs({ brokenAnchors });
		expect(repairs.map(({ name, places }) => [name, places.map(({ address }) => address)])).toEqual([
			["https://site.test/p#a", ["/1", "/3"]],
			["https://site.test/p#b", ["/2"]],
		]);
		const invalidLinks = makeList([1, 2].map((n) => ({ raw: "htp://", from: `/${n}`, text: "" })));
		expect(getInvalidRepairs({ invalidLinks })).toMatchObject([{ address: null, places: [{}, {}] }]);
	});
});

describe("Announcer", () => {
	it("tells each change of status, and progress only now and then", () => {
		const announcer = new Announcer();
		const shown = { id: "job1" } as never;
		const info = {} as never;
		const tell = (now: number, ...jobs: Parameters<typeof makeJobView>[0][]): string | null =>
			announcer.getNews({ jobs: jobs.map(makeJobView), shown, info }, now);
		expect(tell(0, {})).toBeNull();
		expect(tell(1000, {}, { id: "b", status: "queued" })).toBe("Link check of site.test is waiting for its turn.");
		expect(tell(2000, {}, { id: "b", status: "queued" })).toBeNull();
		expect(tell(32_000, {}, { id: "b", status: "queued" })).toBe("4 of 10 addresses done.");
		expect(tell(33_000, { status: "finished" }, { id: "b" })).toBe(
			"Link check of site.test is finished. Link check of site.test has started.",
		);
	});
});

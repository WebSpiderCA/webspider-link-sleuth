import type { Answer, CheckOptions } from "../types/crawl";
import type { FoundLink } from "./foundLinks";
import type { LinkEntry } from "./linkRecords";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { AnchorChecker } from "./anchorChecker";
import { CrawlPlan } from "./crawlPlan";
import { CrawlReporter } from "./crawlProgress";
import { parseCrawlScope } from "./crawlScope";
import { LinkRecords } from "./linkRecords";

// How a crawl uses it is tested in siteChecker.test.ts.

const SITE = "https://site.test";
const LOGGER = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };

let checks: Array<[url: string, isCss: boolean]>;
let events: string[];
let records: LinkRecords;

beforeEach(() => {
	checks = [];
	events = [];
	records = new LinkRecords(100);
});

/** Make a plan for a crawl of site.test. */
function makePlan(options: Partial<CheckOptions> = {}): CrawlPlan {
	const settings = { depth: null, maxUrls: 100, noExternal: false, checkAnchors: true, ...options };
	const scope = parseCrawlScope({ startUrls: [`${SITE}/`], include: [], exclude: ["*/no"], sameDomain: false });
	const reporter = new CrawlReporter(LOGGER, (event) => {
		if (event.type === "result") events.push(`${event.status} ${event.url.replace(SITE, "")}`);
	});
	const startCheck = ({ record }: LinkEntry, isCss: boolean): void => void checks.push([record.url, isCss]);
	return new CrawlPlan(
		{ scope, records, anchors: new AnchorChecker(), reporter, logger: LOGGER, startCheck },
		settings,
	);
}

/** Make a link on the home page. */
function makeLink(address: string, changes: Partial<FoundLink> = {}): FoundLink {
	const url = new URL(address, SITE);
	return { url, kind: "link", from: `${SITE}/`, text: "", tag: "a", isCss: false, ...changes };
}

/** Make an answer: a page that works. */
function makeAnswer(path: string, changes: Partial<Answer> = {}): Answer {
	const finalUrl = new URL(path, SITE).href;
	return {
		finalUrl,
		status: 200,
		headers: {},
		contentType: "text/html",
		redirects: [],
		error: null,
		durationMs: 1,
		...changes,
	};
}

/** Take the next pages to open, as paths. */
function takePaths(plan: CrawlPlan): string[] | undefined {
	return plan.takeLevel()?.map(({ record }) => record.url.replace(SITE, ""));
}

describe("CrawlPlan", () => {
	it("gives the pages nearest to the start first", () => {
		const plan = makePlan();
		plan.addStarts();
		plan.addLink(makeLink("/far"), 3);
		plan.addLink(makeLink("/near"), 1);
		plan.addLink(makeLink("/near2"), 1);

		expect([1, 2, 3, 4].map(() => takePaths(plan))).toEqual([["/"], ["/near", "/near2"], ["/far"], undefined]);
	});

	it("opens pages of the site, and checks everything else once", () => {
		const plan = makePlan({ depth: 1 });
		plan.addLink(makeLink("/page"), 1);
		plan.addLink(makeLink("/past"), 2);
		plan.addLink(makeLink("/doc.pdf"), 1);
		plan.addLink(makeLink("/style", { kind: "asset", isCss: true }), 1);
		plan.addLink(makeLink("https://other.test/"), 1);
		plan.addLink(makeLink("https://other.test/#x"), 2);
		plan.addLink(makeLink("mailto:a@site.test"), 1);

		expect(takePaths(plan)).toEqual(["/page"]);
		expect(checks).toEqual([
			[`${SITE}/past`, false],
			[`${SITE}/doc.pdf`, false],
			[`${SITE}/style`, true],
			["https://other.test/", false],
			["mailto:a@site.test", false],
		]);
	});

	it("records addresses that can't be read, and counts those that are never requested", () => {
		const invalid = { raw: "http://", from: `${SITE}/a.css`, text: "" };
		makePlan().addLinks({ links: [], invalid: [invalid], ignoredSchemes: ["tel:", "tel:"] }, 1);

		expect(records.getFindings()).toMatchObject({
			invalidLinks: [invalid],
			invalidLinkCount: 1,
			ignoredSchemes: { "tel:": 2 },
		});
	});

	it("records what it skips, files in styles included", () => {
		const plan = makePlan({ noExternal: true });
		plan.addLink(makeLink("/no", { kind: "asset", tag: "css" }), 1);
		plan.addLink(makeLink("https://other.test/font.woff", { kind: "asset", tag: "css" }), 1);

		expect(checks).toEqual([]);
		expect(records.getFindings().urls.map(({ status, reason }) => [status, reason])).toEqual([
			["skipped", "excluded"],
			["skipped", "external"],
		]);
	});

	it("doesn't count a link to another part of the same page as a place", () => {
		const plan = makePlan();
		plan.addStarts();
		plan.addLink(makeLink("/#part"), 1);

		expect(records.getFindings().urls).toMatchObject([{ referrerCount: 0 }]);
	});

	it("records both ends of a redirect", () => {
		const plan = makePlan({ depth: 0 });
		plan.addLink(makeLink("/old"), 1);
		const entry = records.add(`${SITE}/old`, { kind: "page", depth: 1, isLink: true, referrer: null })!;
		const redirects = [{ url: `${SITE}/old`, status: 301 }];
		plan.settleAnswer(entry, makeAnswer("/new", { status: 404, redirects }), "request");
		const target = records.getFindings().urls.find(({ url }) => url === `${SITE}/new`);

		expect(entry.record).toMatchObject({ status: "broken", finalUrl: `${SITE}/new`, redirects });
		expect(target).toMatchObject({
			status: "broken",
			finalUrl: null,
			redirects: [],
			depth: 1,
			referrers: [{ from: `${SITE}/old`, tag: "redirect" }],
		});
		expect(events).toEqual(["broken /old", "broken /new"]);
	});

	it("doesn't record a redirect's end that has a check of its own", () => {
		const plan = makePlan();
		plan.addLink(makeLink("https://other.test/a"), 1);
		plan.addLink(makeLink("https://other.test/b"), 1);
		const entry = records.add("https://other.test/a", { kind: "external", depth: 1, isLink: true, referrer: null })!;
		const answer = makeAnswer("https://other.test/b", { redirects: [{ url: "https://other.test/a", status: 302 }] });

		plan.settleAnswer(entry, answer, "request");
		expect(events).toEqual(["redirect https://other.test/a"]);
	});

	it("takes a file it was sent for a file, although it looked like a page", () => {
		const plan = makePlan();
		plan.addLink(makeLink("/download"), 1);
		const [entry] = plan.takeLevel()!;
		plan.settleAnswer(entry, makeAnswer("/download"), "browser");

		expect(entry.record).toMatchObject({ status: "ok", kind: "asset", crawl: null });
	});

	it("opens a page it had only checked, when it turns up nearer", () => {
		const plan = makePlan({ depth: 1 });
		plan.addLink(makeLink("/page"), 2);
		const entry = records.add(`${SITE}/page`, { kind: "page", depth: 2, isLink: true, referrer: null })!;
		plan.settleAnswer(entry, makeAnswer("/page"), "request");

		expect(entry.record.crawl).toBe("past-depth");
		expect(takePaths(plan)).toBeUndefined();
		plan.addLink(makeLink("/page"), 1);
		expect(takePaths(plan)).toEqual(["/page"]);
	});
});

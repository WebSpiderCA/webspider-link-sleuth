import type { Answer, CheckOptions } from "../types/crawl";
import type { FoundLink } from "./foundLinks";
import type { LinkEntry } from "./linkRecords";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { AnchorChecker } from "./anchorChecker";
import { makeResult } from "./checkResults";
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
function makePlan(options: Partial<CheckOptions> = {}, anchors = new AnchorChecker()): CrawlPlan {
	const settings = { depth: null, maxUrls: 100, noExternal: false, checkAnchors: true, ...options };
	const scope = parseCrawlScope({ startUrls: [`${SITE}/`], include: [], exclude: ["*/no"], sameDomain: false });
	const reporter = new CrawlReporter(LOGGER, (event) => {
		if (event.type === "result") events.push(`${event.status} ${event.url.replace(SITE, "")}`);
	});
	const startCheck = ({ record, isCss }: LinkEntry): void => void checks.push([record.url, isCss]);
	return new CrawlPlan({ scope, records, anchors, reporter, logger: LOGGER, startCheck }, settings);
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

	it("shows the steps of redirects that never end, also when they come back to the address itself", () => {
		const plan = makePlan({ depth: 0 });
		plan.addLink(makeLink("/loop"), 1);
		const entry = records.add(`${SITE}/loop`, { kind: "page", depth: 1, isLink: true, referrer: null })!;
		const redirects = [{ url: `${SITE}/loop`, status: 302 }];
		plan.settleAnswer(entry, makeAnswer("/loop", { status: 302, error: "Too many", redirects }), "request");

		expect(entry.record).toMatchObject({ status: "broken", error: "Too many", redirects });
	});

	it("shows no password of a mail link, and keeps the rest as it is written", () => {
		const plan = makePlan();
		for (const address of ["mailto://me:secret@site.test", "mailto://me@site.test/#x", "mailto:a:b@site.test"]) {
			plan.addLink(makeLink(address), 1);
		}

		expect(checks.map(([url]) => url)).toEqual([
			"mailto://me@site.test",
			"mailto://me@site.test/",
			"mailto:a:b@site.test",
		]);
	});

	it("keeps no anchors of a page there is no room for, but those within a page", () => {
		records = new LinkRecords(1);
		const anchors = new AnchorChecker();
		const plan = makePlan({ maxUrls: 1 }, anchors);
		plan.addStarts();
		plan.addLink(makeLink("/left-out#x"), 1);
		plan.addLink(makeLink("/#y"), 1);
		for (const path of ["/left-out", "/"]) anchors.addPage(SITE + path, new Set());

		expect(anchors.getBroken().map(({ fragment }) => fragment)).toEqual(["y"]);
	});

	it("asks again for a style sheet that was checked as something else, once", () => {
		const plan = makePlan();
		plan.addLink(makeLink("/theme.css"), 1);
		const entry = records.add(`${SITE}/theme.css`, { kind: "asset", depth: 1, isLink: true, referrer: null })!;
		plan.settle(entry, makeResult({ status: "ok" }));
		expect(checks).toHaveLength(1);

		const css = makeLink("/theme.css", { kind: "asset", isCss: true });
		plan.addLink(css, 1);
		expect(checks.slice(1)).toEqual([[`${SITE}/theme.css`, true]]);
		entry.isCssRead = true;
		plan.addLink(css, 1);
		expect(checks).toHaveLength(2);
	});

	it("doesn't ask again for a style sheet that is broken or a page", () => {
		const plan = makePlan();
		for (const [path, result] of [
			["/gone.css", makeResult({ status: "broken" })],
			["/page.css", makeResult({ status: "ok", contentType: "text/html" })],
		] as const) {
			const entry = records.add(SITE + path, { kind: "asset", depth: 1, isLink: false, referrer: null })!;
			plan.settle(entry, result);
			plan.addLink(makeLink(path, { kind: "asset", isCss: true }), 1);
		}

		expect(checks).toEqual([]);
	});

	it("opens a page that doesn't say what it is, but no file", () => {
		const plan = makePlan();
		plan.addLink(makeLink("https://other.test/a"), 1);
		const entry = records.add("https://other.test/a", { kind: "external", depth: 1, isLink: true, referrer: null })!;
		for (const path of ["/untyped", "/untyped.zip"]) {
			plan.settleAnswer(entry, makeAnswer(path, { contentType: "" }), "request");
		}

		expect(takePaths(plan)).toEqual(["/untyped"]);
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

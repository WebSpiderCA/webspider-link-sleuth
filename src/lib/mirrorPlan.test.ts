import type { CrawlEvent } from "../types/crawl";
import type { MirrorOptions } from "../types/mirror";
import type { ItemResult, MirrorItem, SavedContent } from "./mirrorPlan";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { CrawlReporter } from "./crawlProgress";
import { parseCrawlScope } from "./crawlScope";
import { MirrorPlan } from "./mirrorPlan";
import { MirrorRules } from "./mirrorRules";

const SITE = "https://site.test";
const LOGGER = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
const USED = { depth: 0, use: "used", isCss: false } as const;

let events: CrawlEvent[];

beforeEach(() => {
	events = [];
});

/** Make a plan for a mirror that starts at the site's home page. */
function makePlan(options: Partial<Pick<MirrorOptions, "depth" | "maxUrls">> = {}): MirrorPlan {
	const scope = parseCrawlScope({ startUrls: [`${SITE}/`], include: [], exclude: [], sameDomain: false });
	const rules = new MirrorRules(scope, { noParent: false, spanHosts: false, accept: [], reject: [] });
	const reporter = new CrawlReporter(LOGGER, (event) => void events.push(event));
	const plan = new MirrorPlan({ scope, rules, reporter }, { depth: null, maxUrls: 100, ...options });
	plan.addStarts();
	return plan;
}

/** Get an address of the site. */
function getUrl(path: string): URL {
	return new URL(path, SITE);
}

/** Make a saved result. */
function makeSaved(name: string, changes: Partial<SavedContent> = {}): Extract<ItemResult, { type: "saved" }> {
	const file = { path: name, size: 1, hash: name };
	return {
		type: "saved",
		content: { file, contentType: "text/html", form: "sent", status: 200, title: "", ...changes },
	};
}

/** Get the paths of a level's pages, or null when there is none. */
function getPaths(items: MirrorItem[] | null): string[] | null {
	return items && items.map(({ url }) => new URL(url).pathname);
}

describe("MirrorPlan", () => {
	it("gives the pages level by level, each once", () => {
		const plan = makePlan({ depth: 2 });
		expect(getPaths(plan.takeLevel())).toEqual(["/"]);
		plan.addPage(getUrl("/far"), 2);
		plan.addPage(getUrl("/near"), 1);
		plan.addPage(getUrl("/near#part"), 2);
		plan.addPage(getUrl("/past"), 3);
		// A frame of the first page.
		plan.addPage(getUrl("/frame"), 0);
		expect([plan.takeLevel(), plan.takeLevel(), plan.takeLevel(), plan.takeLevel()].map(getPaths)).toEqual([
			["/frame"],
			["/near"],
			["/far"],
			null,
		]);
		expect(plan.getFindings().skipped).toContainEqual({ url: `${SITE}/past`, reason: "depth" });
	});

	it("stops at the limit on addresses, but has room for where one leads", () => {
		const plan = makePlan({ maxUrls: 2 });
		const file = plan.addFile(getUrl("/a.png"), USED)!;
		expect(plan.addFile(getUrl("/b.png"), USED)).toBeNull();
		expect(plan.getTarget(file, `${SITE}/c.png`).url).toBe(`${SITE}/c.png`);
		plan.addRedirects(file, [], `${SITE}/c.png`);
		// The two of them count as one address, and one that isn't taken doesn't count.
		expect(plan.addFile(getUrl("/c.png"), USED)).not.toBeNull();
		expect(plan.addFile(getUrl("/d.png"), USED)).toBeNull();
		expect(plan.getFindings()).toMatchObject({ isTruncated: true });
		expect(plan.getFindings().skipped).toContainEqual({ url: `${SITE}/b.png`, reason: "max-urls" });
	});

	it("counts a redirect and where it leads as one address, and takes the shorter way there", () => {
		const plan = makePlan({ maxUrls: 4 });
		const [first, second] = ["/1.png", "/2.png"].map((path) => plan.addFile(getUrl(path), { ...USED, depth: 3 })!);
		plan.addRedirects(first, [], plan.getTarget(first, `${SITE}/new.png`).url);
		second.depth = 1;
		expect(plan.getTarget(second, `${SITE}/new.png`).depth).toBe(1);
		plan.addRedirects(second, [], `${SITE}/new.png`);
		// The start, the two links, and room for one more.
		expect(plan.addFile(getUrl("/3.png"), USED)).not.toBeNull();
		expect(plan.addFile(getUrl("/4.png"), USED)).toBeNull();
	});

	it("takes a file a page uses, although it was left out as a link", () => {
		const plan = makePlan();
		const url = new URL("https://cdn.test/a.png");
		expect(plan.addFile(url, { ...USED, use: "linked" })).toBeNull();
		expect(plan.getFindings().skipped).toContainEqual({ url: url.href, reason: "external" });
		const item = plan.addFile(url, { ...USED, isCss: true, charset: "koi8-r" });
		expect(item).toMatchObject({ isUsed: true, isCss: true, charset: "koi8-r" });
		expect(plan.addFile(url, { ...USED, charset: "utf-8" })).toMatchObject({ isCss: true, charset: "koi8-r" });
		plan.settle(item!, makeSaved("1"));
		expect(plan.getFindings().skipped.map((skipped) => skipped.url)).not.toContain(url.href);
	});

	it("opens a page after all that looked like a file, one click further", () => {
		const plan = makePlan({ depth: 1 });
		plan.takeLevel();
		const near = plan.addFile(getUrl("/Node.js"), { ...USED, use: "linked" })!;
		const far = plan.addFile(getUrl("/Vue.js"), { ...USED, use: "linked", depth: 1 })!;
		plan.openAsPage(near);
		plan.openAsPage(far);
		expect(plan.takeLevel()).toEqual([expect.objectContaining({ url: near.url, depth: 1 })]);
		expect(plan.takeLevel()).toBeNull();
		expect(far.result).toEqual({ type: "skipped", reason: "depth" });
	});

	it("doesn't open a file it has as a page, but does open a page that was saved as a file", () => {
		const plan = makePlan();
		plan.takeLevel();
		plan.settle(plan.addFile(getUrl("/image"), USED)!, makeSaved("1", { contentType: "image/png" }));
		plan.settle(plan.addFile(getUrl("/embedded"), USED)!, makeSaved("2"));
		plan.addPage(getUrl("/image"), 1);
		plan.addPage(getUrl("/embedded"), 1);
		expect(getPaths(plan.takeLevel())).toEqual(["/embedded"]);
	});

	it("keeps the first file, unless Chrome's page comes after the site's", () => {
		const plan = makePlan();
		const item = plan.addFile(getUrl("/a"), USED)!;
		const [first, second, shown] = [makeSaved("1"), makeSaved("2"), makeSaved("3", { form: "shown" })];
		expect(plan.settle(item, first)).toBeNull();
		expect(plan.settle(item, second)).toBe(second.content.file);
		expect(plan.settle(item, shown)).toBe(first.content.file);
		expect(plan.settle(item, { type: "failed", status: null, error: "late" })).toBeNull();
		plan.settle(item, makeSaved("4", { isPage: true, note: "As the site sent it" }));
		expect(shown.content.note).toBeUndefined();
		expect(plan.getFindings().saved).toEqual([{ item, content: shown.content }]);
	});

	it("remembers every step of a redirect", () => {
		const plan = makePlan();
		const item = plan.addFile(getUrl("/1"), USED)!;
		const hops = ["/1", "/2"].map((path) => ({ url: SITE + path, status: 301 }));
		plan.addRedirects(item, hops, `${SITE}/3`);
		expect([...plan.getFindings().redirects]).toEqual([
			[`${SITE}/1`, `${SITE}/3`],
			[`${SITE}/2`, `${SITE}/3`],
		]);
		expect(item.result).toEqual({ type: "moved" });
	});

	it("tells each result, and counts what has none as stopped", () => {
		const plan = makePlan();
		const [start] = plan.takeLevel()!;
		start.isOpened = true;
		plan.settle(start, makeSaved("1", { note: "Partly" }));
		plan.settle(plan.addFile(getUrl("/a.png"), USED)!, { type: "blocked", status: 403, error: "HTTP 403" });
		plan.settle(plan.addFile(getUrl("/b.png"), USED)!, { type: "skipped", reason: "max-size", detail: "Too big" });
		plan.addFile(getUrl("/c.png"), USED);

		expect(events.filter(({ type }) => type === "result")).toMatchObject([
			{ url: `${SITE}/`, status: "ok", kind: "page", httpStatus: 200, problem: "Partly" },
			{ url: `${SITE}/a.png`, status: "blocked", kind: "asset", httpStatus: 403, problem: "HTTP 403" },
			{ url: `${SITE}/b.png`, status: "skipped", httpStatus: null, problem: "Too big" },
		]);
		expect(plan.getFindings()).toMatchObject({
			errors: [{ url: `${SITE}/a.png`, result: "blocked", status: 403 }],
			skipped: [
				{ url: `${SITE}/b.png`, reason: "max-size", detail: "Too big" },
				{ url: `${SITE}/c.png`, reason: "stopped" },
			],
		});
	});

	it("lists only so many addresses that were left out, and says that there are more", () => {
		const plan = makePlan();
		for (let i = 0; i < 10_001; i++) plan.addPage(new URL(`https://other.test/${i}`), 1);
		const { skipped, hasMoreSkipped } = plan.getFindings();
		// The start address has no result either.
		expect(skipped).toHaveLength(10_001);
		expect(hasMoreSkipped).toBe(true);
	});
});

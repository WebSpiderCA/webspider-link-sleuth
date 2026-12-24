import type { Browser, BrowserContext, Page } from "playwright-core";

import { chromium } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import type { CheckFindings } from "../../src/types/report";

import { buildCheckReport } from "../../src/lib/checkReport";
import { writeCheckReport } from "../../src/lib/reportWriter";
import {
	HOSTILE_TEXTS,
	makeFindings,
	makeFullFindings,
	makeReferrers,
	makeUrl,
	SITE,
} from "../fixtures/sampleFindings";

const PHONE = { width: 375, height: 800 };
/** Enough for a real page, and far below the 650,000 elements that 50,000 links once made. */
const MAX_ELEMENTS = 10_000;

let browser: Browser;
let context: BrowserContext;
let dir: string;
/** What went wrong in the page, and every request except the one for the report itself. */
let problems: string[];

beforeAll(async () => {
	browser = await chromium.launch({ channel: "chrome" });
});

afterAll(async () => {
	await browser?.close();
});

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "webspider-report-e2e-"));
	context = await browser.newContext();
	problems = [];
});

afterEach(async () => {
	await context.close();
	await rm(dir, { recursive: true, force: true });
});

/**
 * Write a report and open it as a user would, from the disk.
 * @param findings What the check found
 * @return The page. What goes wrong in it is added to `problems`
 */
async function openReport(findings: CheckFindings): Promise<Page> {
	const files = await writeCheckReport(dir, buildCheckReport(findings));
	const page = await context.newPage();
	const reportUrl = pathToFileURL(files.html).href;
	page.on("pageerror", (err) => problems.push(String(err)));
	page.on("console", (message) => problems.push(message.text()));
	page.on("dialog", (dialog) => {
		problems.push(`dialog: ${dialog.message()}`);
		void dialog.dismiss();
	});
	page.on("request", (request) => {
		const url = request.url();
		if (url !== reportUrl && !url.startsWith("data:")) problems.push(`request: ${url}`);
	});
	await page.goto(reportUrl);
	return page;
}

/**
 * Read the first column of a list.
 * @param page The report
 * @param id The list
 * @return The text of each row's first cell
 */
function readFirstColumn(page: Page, id: string): Promise<string[]> {
	return page.locator(`#list-${id} tbody td:first-child`).allTextContents();
}

describe("the HTML report in Chrome", () => {
	it("shows every kind of result, and why the report is partial", async () => {
		const page = await openReport(makeFullFindings());
		expect(await page.title()).toBe("Link report: site.test - WebSpider Link Sleuth");
		expect(await page.locator(".notice").textContent()).toContain("cancelled");
		expect(await readFirstColumn(page, "broken")).toEqual(["https://down.test/", `${SITE}/gone`, "mailto:nobody"]);
		expect(await readFirstColumn(page, "blocked")).toEqual(["https://guarded.test/"]);
		expect(await readFirstColumn(page, "anchors")).toEqual([`${SITE}/list?p=1#100%25%20sure`]);
		expect(await readFirstColumn(page, "invalid")).toEqual(["http://bad host/"]);
		expect(await readFirstColumn(page, "unread")).toEqual([`${SITE}/frames`, `${SITE}/unread`]);
		expect(await readFirstColumn(page, "skipped")).toHaveLength(3);
		expect(await readFirstColumn(page, "redirects")).toEqual([`${SITE}/old`]);
		expect(await readFirstColumn(page, "mailto")).toEqual(["mailto:nobody", "mailto:info@site.test"]);
		expect(await readFirstColumn(page, "all")).toHaveLength(17);
		// Each heading's number fits its list.
		for (const id of ["broken", "blocked", "anchors", "invalid", "unread", "skipped", "redirects", "mailto", "all"]) {
			const count = await page.locator(`#list-${id} h2 .count`).textContent();
			expect(count).toBe(String((await readFirstColumn(page, id)).length));
		}
		const places = page.locator("#list-broken tr", { hasText: "/gone" }).locator("td").last();
		expect(await places.locator("summary").textContent()).toBe("1,297 more");
		expect(await places.locator("li").last().textContent()).toBe("and 1,290 more places");
		expect(problems).toEqual([]);
	});

	it("shows all pages of the site by folder", async () => {
		const page = await openReport(
			makeFindings({ urls: ["/", "/list?p=1", "/list?p=2", "/docs/a/b.html"].map((path) => makeUrl(SITE + path)) }),
		);
		const tree = page.locator("#list-pages .tree");
		await tree.locator("summary", { hasText: "docs/" }).click();
		await tree.locator("summary", { hasText: /^a\// }).click();
		const links = tree.locator("a");
		// A folder is filled just after it opens.
		await expect.poll(() => links.allTextContents()).toEqual([`${SITE}/`, "list?p=1", "list?p=2", "b.html"]);
		expect(await links.last().getAttribute("href")).toBe(`${SITE}/docs/a/b.html`);
	});

	it("keeps sites apart in the folders, and shows large folders in steps", async () => {
		const urls = Array.from({ length: 150 }, (_item, i) => makeUrl(`https://b.test/${i}`));
		const page = await openReport(makeFindings({ urls: [makeUrl(`${SITE}/`), makeUrl("https://b.test/"), ...urls] }));
		const tree = page.locator("#list-pages .tree");
		expect(await tree.locator("summary").allTextContents()).toEqual(["https://b.test/ 151", `${SITE}/ 1`]);
		await tree.locator("summary").first().click();
		await expect.poll(() => tree.locator("a").count()).toBe(100);
		await tree.getByRole("button", { name: "Show more (51 left)" }).click();
		expect(await tree.locator("a").count()).toBe(151);
		expect(await tree.getByRole("button").count()).toBe(0);
	});

	it("opens a page as deep as an address in the sitemap can be", async () => {
		// The most folders with names that fit in a sitemap's 2,047 characters.
		const page = await openReport(makeFindings({ urls: [makeUrl(`${SITE}/${"x/".repeat(1014)}`)] }));
		const folders = page.locator("#list-pages .tree summary");
		// A folder is filled just after it opens.
		await expect.poll(() => folders.allTextContents()).toEqual([`${SITE}/ 1`, "x/ 1"]);
		await folders.last().click();
		await expect.poll(() => folders.count()).toBe(3);
		expect(problems).toEqual([]);
	});

	it("never cuts a character in half", async () => {
		// The cut comes after 300 characters: once inside the emoji, once just after it.
		const urls = [299, 298].map((length) => makeUrl(`${"mailto:".padEnd(length, "x")}😀yz`, { kind: "mailto" }));
		const page = await openReport(makeFindings({ urls }));
		const shown = (await readFirstColumn(page, "mailto")).sort((a, b) => a.length - b.length);
		expect(shown).toEqual([`${"mailto:".padEnd(299, "x")}…`, `${"mailto:".padEnd(298, "x")}😀…`]);
	});

	it("runs and loads nothing that comes from the crawled site", async () => {
		const attack = HOSTILE_TEXTS.join(" ");
		const urls = HOSTILE_TEXTS.flatMap((text, i) => {
			const change = {
				title: text,
				contentType: text,
				error: text,
				crawlError: text,
				referrers: [{ from: `${SITE}/?${text}`, text, tag: text }],
				mx: [text],
			};
			return [
				makeUrl(`${SITE}/${i}/${text}`, { ...change, crawl: "failed" }),
				makeUrl(`${SITE}/${i}?${text}`, { ...change, status: "broken" }),
				makeUrl(`mailto:${text}`, { ...change, kind: "mailto" }),
				makeUrl(`javascript:window.pwned=1//${text}`, { ...change, status: "redirect", finalUrl: `data:,${text}` }),
			];
		});
		const findings = makeFindings({
			urls,
			startUrls: [`${SITE}/${attack}`, `javascript:window.pwned=1//${attack}`],
			brokenAnchors: [{ from: `javascript:window.pwned=1`, to: `${SITE}/`, fragment: attack, text: attack }],
			invalidLinks: [{ raw: attack, from: "javascript:window.pwned=1", text: attack }],
			invalidLinkCount: 1,
			ignoredSchemes: { [attack]: 1 },
			stopReason: "failed",
			stopError: attack,
		});
		findings.options.include = [attack];
		findings.options.browser = attack;
		const page = await openReport(findings);
		for (const summary of await page.locator("summary:visible").all()) await summary.click();
		// Every text was shown as it is, so nothing in it became an element.
		expect(await readFirstColumn(page, "all")).toHaveLength(urls.length);
		expect(await page.locator("img, iframe, evil, [onerror], [onmouseover]").count()).toBe(0);
		expect(await page.locator("script").count()).toBe(2);
		const schemes = await page
			.locator("a[href]")
			.evaluateAll((links) => links.map((link) => (link as HTMLAnchorElement).protocol));
		expect(new Set(schemes)).toEqual(new Set(["file:", "https:", "mailto:"]));
		expect(await page.evaluate("window.pwned")).toBeUndefined();
		expect(problems).toEqual([]);
	});

	it("has a security policy that stops scripts, requests and HTML even if a text got through", async () => {
		const page = await openReport(makeFindings());
		const results = await page.evaluate(async () => {
			const script = document.createElement("script");
			let isScriptTextRefused = false;
			try {
				script.textContent = "window.pwned = 1";
				document.body.append(script);
			} catch {
				isScriptTextRefused = true;
			}
			let isHtmlRefused = false;
			try {
				document.body.innerHTML = "<b>x</b>";
			} catch {
				isHtmlRefused = true;
			}
			const image = new Image();
			const isImageRefused = await new Promise((resolve) => {
				image.onerror = (): void => resolve(true);
				image.onload = (): void => resolve(false);
				image.src = "https://evil.test/x.png";
			});
			const isFetchRefused = await fetch("https://evil.test/").then(
				() => false,
				() => true,
			);
			return { isScriptTextRefused, isHtmlRefused, isImageRefused, isFetchRefused };
		});
		expect(results).toMatchObject({ isHtmlRefused: true, isImageRefused: true, isFetchRefused: true });
		expect(await page.evaluate("window.pwned")).toBeUndefined();
		expect(problems.some((problem) => problem.includes("Content Security Policy"))).toBe(true);
	});

	it("searches, filters and sorts", async () => {
		const page = await openReport(makeFullFindings());
		const list = page.locator("#list-all");
		await list.getByLabel("Search").fill("PAGE list");
		expect(await readFirstColumn(page, "all")).toEqual([`${SITE}/list?p=1`, `${SITE}/list?p=2`]);
		expect(await list.getByRole("status").textContent()).toBe("1–2 of 2");
		await list.getByLabel("Search").fill("nothing like this");
		expect(await list.getByRole("status").textContent()).toBe("0 of 0");
		await list.getByLabel("Search").fill("");
		await list.getByLabel("Status").selectOption("broken");
		expect(await readFirstColumn(page, "all")).toHaveLength(3);

		const heading = list.getByRole("columnheader", { name: "Places" });
		await heading.getByRole("button").click();
		expect(await heading.getAttribute("aria-sort")).toBe("ascending");
		expect((await readFirstColumn(page, "all")).at(-1)).toBe(`${SITE}/gone`);
		await heading.getByRole("button").click();
		expect(await heading.getAttribute("aria-sort")).toBe("descending");
		expect((await readFirstColumn(page, "all"))[0]).toBe(`${SITE}/gone`);
	});

	it("stays small and quick with 50,000 links", async () => {
		const urls = Array.from({ length: 50_000 }, (_item, i) =>
			makeUrl(`${SITE}/section-${i % 40}/page-${i}`, { referrers: makeReferrers(25), referrerCount: 900 }),
		);
		const page = await openReport(makeFindings({ urls }));
		expect(await page.locator("*").count()).toBeLessThan(MAX_ELEMENTS);
		const list = page.locator("#list-all");
		expect(await list.getByRole("status").textContent()).toBe("1–50 of 50,000");
		await list.getByRole("button", { name: "Next" }).first().click();
		expect(await list.getByRole("status").textContent()).toBe("51–100 of 50,000");
		await list.getByLabel("Search").fill("page-49999");
		expect(await readFirstColumn(page, "all")).toEqual([`${SITE}/section-39/page-49999`]);
		expect(problems).toEqual([]);
	});

	it("works by keyboard, and keeps the focus where it was", async () => {
		const urls = Array.from({ length: 120 }, (_item, i) => makeUrl(`${SITE}/${i}`));
		const page = await openReport(makeFindings({ urls }));
		await page.keyboard.press("Tab");
		expect(await page.evaluate("document.activeElement.textContent")).toBe("Skip to the results");
		const next = page.locator("#list-all").getByRole("button", { name: "Next" }).first();
		await next.focus();
		for (let i = 0; i < 4; i++) await page.keyboard.press("Enter");
		const status = page.locator("#list-all").getByRole("status");
		expect(await status.textContent()).toBe("101–120 of 120");
		expect(await next.evaluate((button) => button === document.activeElement)).toBe(true);
		expect(await next.getAttribute("aria-disabled")).toBe("true");
		const sort = page.locator("#list-all").getByRole("button", { name: "Address" });
		await sort.focus();
		await page.keyboard.press("Space");
		expect(await status.textContent()).toBe("1–50 of 120");
		expect(await sort.evaluate((button) => button === document.activeElement)).toBe(true);
	});

	it.each(["light", "dark"] as const)("fits a phone, in %s", async (colorScheme) => {
		await context.close();
		context = await browser.newContext({ viewport: PHONE, colorScheme });
		const findings = makeFullFindings();
		findings.urls.push(makeUrl(`${SITE}/${"long".repeat(200)}`, { status: "broken", title: "T".repeat(300) }));
		const page = await openReport(findings);
		expect(await page.evaluate("document.documentElement.scrollWidth")).toBe(PHONE.width);
		const cells = page.locator("#list-all tbody tr").first().locator("td");
		const [first, second] = [await cells.nth(0).boundingBox(), await cells.nth(1).boundingBox()];
		expect(second?.y).toBeGreaterThan(first?.y ?? Infinity);
		const background = await page.evaluate("getComputedStyle(document.body).backgroundColor");
		expect(background).toBe(colorScheme === "dark" ? "rgb(15, 23, 42)" : "rgb(248, 250, 252)");
	});

	it("shows the counts and a note without JavaScript", async () => {
		await context.close();
		context = await browser.newContext({ javaScriptEnabled: false });
		const page = await openReport(makeFullFindings());
		expect(await page.locator("noscript p").isVisible()).toBe(true);
		expect(await page.locator(".counts .bad dd").first().textContent()).toBe("3");
	});
});

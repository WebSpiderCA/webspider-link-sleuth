import type { AppScreen } from "../fixtures/appScreen";
import type { Page } from "playwright-core";

import { describe, expect, it } from "vitest";

import { makeCheckResult, makeList, makeMirrorResult, makeResultUrl } from "../fixtures/appResults";
import { getStatus, prepareScreens, startFromForm } from "../fixtures/appScreen";

const HOSTILE = `<img src=x onerror="window.isHacked=1"><script>window.isHacked=1</script>\u202egnp.exe`;
const MANY = 10_000;

let screen: AppScreen;
prepareScreens((started) => (screen = started));

/** Get the job that was started last. */
const getRun = (): ReturnType<ReturnType<AppScreen["getJobs"]>["getRuns"]>[number] => {
	const run = screen.getJobs().getRuns().at(-1);
	if (!run) throw new Error("No job was started.");
	return run;
};

/** Tell that an address is broken. */
function tellBroken(url: string, problem = "HTTP 404"): void {
	getRun().extras.onEvent({ type: "result", url, status: "broken", kind: "page", httpStatus: 404, problem });
}

const getVerdict = async (page: Page): Promise<string | null> => page.locator(".verdict-text").textContent();

describe("the app's page", () => {
	it("shows a job that waits, one that failed, and one that was stopped before it started", async () => {
		const page = await screen.open();
		for (const name of ["a", "b", "c"]) {
			await page.getByRole("button", { name: "New" }).click();
			await startFromForm(page, `${name}.test`);
		}
		await page.getByText("2 run at a time.").waitFor();
		await page.getByRole("button", { name: "Take it out" }).click();
		expect(await getVerdict(page)).toContain("before it started");

		getRun().fail(new Error("The browser didn't start."));
		await page.getByRole("link", { name: "Link check of b.test" }).click();
		expect(await getVerdict(page)).toContain("didn't work");
		await page.getByText("The browser didn't start.").waitFor();
		await page.getByRole("button", { name: "Try again" }).click();
		await page.getByRole("button", { name: "Stop" }).waitFor();
		expect(screen.getJobs().getRuns()).toHaveLength(3);
		await page.getByRole("link", { name: "Link check of c.test" }).click();
		await page.getByRole("button", { name: "Remove from the list" }).click();
		await page.getByRole("heading", { name: "Check a website" }).waitFor();
		expect(await page.locator(".jobs li").count()).toBe(3);
	});

	it("says that a job is stopping, and then what is missing, in the form's own words", async () => {
		const page = await screen.open();
		screen.getJobs().waitAfterCancel();
		await startFromForm(page, "site.test");
		getRun().extras.onEvent({ type: "progress", found: 9, finished: 4, broken: 0, blocked: 0, pagesRead: 1 });
		await page.getByRole("button", { name: "Stop" }).click();
		await page.getByText("Stopping. What was found so far is being written.").waitFor();
		expect(await page.locator(".actions button").count()).toBe(0);
		expect(await page.locator(".jobs p").textContent()).toBe("Stopping 4 of 9 addresses done");
		const partialReasons = ["It reached its limit of 9 addresses (--max-urls), so others were left out."];
		getRun().end({ stopReason: "cancelled", result: makeCheckResult({ partialReasons }) });
		await page.getByText('9 addresses ("Address limit"), so').waitFor();
		expect(await getStatus(page).textContent()).toBe("Stopped early");
	});

	it("says that an earlier copy is still there after an update that failed", async () => {
		const page = await screen.open();
		await page.getByLabel("Save a copy").check();
		await startFromForm(page, "site.test", "Save a copy");
		const result = makeMirrorResult({ isOldCopyKept: true, stopReason: "failed", stopError: "Disk full." });
		const error = { url: "https://site.test/x", result: "blocked" as const, status: 403, error: "HTTP 403" };
		result.errors = makeList([error], 101);
		result.summary.blocked = 101;
		getRun().end({ result, stopReason: "failed", stopError: "Disk full." });
		expect(await getVerdict(page)).toContain("Your earlier copy is still there, unchanged.");
		await page.getByText("Something went wrong: Disk full.").waitFor();
		await page.getByText("The whole lists are in the file mirror.json").waitFor();
		expect(await getStatus(page).textContent()).toBe("Failed");
	});

	it("lists what a copy doesn't have: files that failed, and what was left out, by reason", async () => {
		const page = await screen.open();
		await page.getByLabel("Save a copy").check();
		await startFromForm(page, "site.test", "Save a copy");
		const failed = { url: "https://site.test/gone.css", result: "failed" as const, status: 404, error: "HTTP 404" };
		const skipped = Array.from({ length: 7 }, (_item, i) => ({
			url: `https://site.test/${i}`,
			reason: "robots.txt" as const,
		}));
		const lists = { errors: makeList([failed]), skipped: makeList(skipped) };
		getRun().end({ result: makeMirrorResult(lists, { errors: 1, skipped: 7 }) });

		const failedSection = page.locator("section, details").filter({ hasText: "The site didn't give these." });
		await failedSection.getByRole("link", { name: "gone.css" }).waitFor();
		const skippedSection = page.locator("details").filter({ hasText: "kept these out of the copy." });
		await skippedSection.locator("summary").click();
		await skippedSection.getByText("and 2 more addresses").waitFor();
		expect(await skippedSection.getByRole("link").count()).toBe(5);
	});

	it("shows hostile text as text, and makes no link of an address that isn't safe", async () => {
		const page = await screen.open();
		await startFromForm(page, "site.test");
		tellBroken("javascript:window.isHacked=1", HOSTILE);
		getRun().extras.logger.info(HOSTILE);
		await page.getByText(/^Log \(/).click();
		await page.locator(".log li", { hasText: "onerror" }).waitFor();
		const places = [{ from: "javascript:window.isHacked=1", text: HOSTILE, tag: "a" }];
		const item = makeResultUrl("javascript:window.isHacked=1", { problem: HOSTILE, referrers: places });
		getRun().end({
			result: makeCheckResult({
				broken: makeList([item]),
				brokenAnchors: makeList([{ from: "data:,x", to: "https://site.test/", fragment: HOSTILE, text: HOSTILE }]),
				invalidLinks: makeList([{ raw: HOSTILE, from: "https://site.test/", text: HOSTILE }]),
				partialReasons: [HOSTILE],
			}),
		});
		await page.locator(".verdict-text").waitFor();
		const found = await page.evaluate(() => ({
			isHacked: "isHacked" in window,
			added: document.querySelectorAll("article img, article script").length,
			links: [...document.querySelectorAll<HTMLAnchorElement>("article a")].map((link) => link.protocol),
			text: document.querySelector("article")?.textContent ?? "",
		}));
		expect(found).toMatchObject({ isHacked: false, added: 0 });
		expect(found.links.length).toBeGreaterThan(2);
		expect(found.links.filter((protocol) => !/^https?:$/.test(protocol))).toEqual([]);
		expect(found.text).toContain("<script>window.isHacked=1</script>");
		expect(found.text).not.toContain("\u202e");
	});

	it("stays quick with many problems and lines, and leaves the log where its reader is", async () => {
		const page = await screen.open();
		await startFromForm(page, "site.test");
		await page.getByText(/^Log \(/).click();
		for (let i = 0; i < 100; i++) getRun().extras.logger.info(`first ${i}`);
		await page.locator(".log li", { hasText: "first 99" }).waitFor();
		await page.locator(".log").evaluate((log) => (log.scrollTop = 0));
		getRun().extras.logger.info("one more");
		await page.locator(".log li", { hasText: "one more" }).waitFor();
		expect(await page.locator(".log").evaluate((log) => log.scrollTop)).toBe(0);

		for (let i = 0; i < MANY; i++) {
			tellBroken(`https://site.test/${i}`);
			getRun().extras.logger.info(`line ${i}`);
		}
		getRun().extras.onEvent({ type: "progress", found: MANY, finished: MANY, broken: MANY, blocked: 0, pagesRead: 1 });
		await page.locator(".log li", { hasText: `line ${MANY - 1}` }).waitFor();
		await page.getByText("9,900 more so far").waitFor();
		expect(await page.locator(".log li").count()).toBeLessThanOrEqual(600);
		expect(await page.locator(".live + .section .rows > li").count()).toBe(100);
	});

	it("tries again when the connection is lost, while the job goes on, and says when the app was closed", async () => {
		const page = await screen.open({}, (blank) => blank.route("**/api/events*", (route) => route.abort()));
		await page.getByText("The app doesn't answer.").waitFor();
		const { id } = await screen.getApp().startJob({ mode: "check", startUrls: ["https://site.test/"] });
		await page.unroute("**/api/events*");
		await page.getByRole("button", { name: "Try now" }).click();
		await page.getByRole("link", { name: "Link check of site.test" }).click();
		expect([await getStatus(page).textContent(), page.url()]).toEqual(["Running", expect.stringContaining(id)]);
		expect(await page.getByText("The app doesn't answer.").isVisible()).toBe(false);

		await screen.getApp().getApp().stop();
		await page.getByText("The app was closed.").waitFor();
		expect(await page.getByRole("button", { name: "Change settings" }).count()).toBe(0);
	});

	it("shows nothing of a job that is gone, when its removal was missed", async () => {
		const { id } = await screen.getApp().startJob({ mode: "check", startUrls: ["https://site.test/"] });
		getRun().end();
		await screen.getApp().waitForEnd(id);
		const page = await screen.open({}, (blank) => blank.route("**/api/events*", (route) => route.abort()));
		await page.getByRole("link", { name: "Link check of site.test" }).click();
		await page.reload();
		await page.locator(".verdict-text").waitFor();
		await screen.getApp().send(`/api/jobs/${id}/remove`);
		await page.route("**/api/events*", (route) => route.fulfill({ body: '{"type":"reset","seq":99}\n' }));
		// The page connects again by itself, while the keyboard is in what goes away.
		await page.locator("article a").first().focus();
		await page.locator("h1:focus", { hasText: "This one can't be shown" }).waitFor();
		expect(await page.locator("article .badge:visible, article .verdict:visible, article a:visible").count()).toBe(0);
		expect(await page.locator("article button:visible").allTextContents()).toEqual(["Start a new one"]);
	});

	it("asks to open the app again without its session, and forgets a secret that is old", async () => {
		const page = await screen.open();
		const second = await page.context().newPage();
		await second.goto(screen.getApp().getApp().address);
		const heading = second.getByRole("heading", { name: "Open the app again" });
		await heading.waitFor();
		expect(await heading.evaluate((element) => element === document.activeElement)).toBe(true);
		expect(await second.getByLabel("Address of the website").isVisible()).toBe(false);

		await page.evaluate(() => sessionStorage.setItem("webspider-secret", "old"));
		await page.reload();
		await page.getByRole("heading", { name: "Open the app again" }).waitFor();
		expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
	});

	it("looks again for a browser when there is none", async () => {
		let browsers: unknown[] = [];
		const page = await screen.open({}, (blank) =>
			blank.route("**/api/info", async (route) => {
				const response = await route.fetch();
				await route.fulfill({ response, json: { ...((await response.json()) as object), browsers } });
			}),
		);
		const button = page.getByRole("button", { name: "Check the links" });
		await page.getByText("No browser was found").waitFor();
		expect(await button.isDisabled()).toBe(true);
		browsers = [{ id: "chrome", name: "Google Chrome" }];
		await page.getByLabel("Address of the website").fill("kept.test");
		await page.getByText("More settings").click();
		await page.getByLabel("The folder's name").fill("mine");
		await page.getByRole("button", { name: "Look again" }).click();
		await page.getByText("No browser was found").waitFor({ state: "hidden" });
		expect(await button.isDisabled()).toBe(false);
		expect(await page.getByLabel("Address of the website").inputValue()).toBe("kept.test");
		await page.getByText('goes into the folder "mine"').waitFor();
	});
});

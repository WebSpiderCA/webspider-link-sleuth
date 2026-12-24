import type { AppScreen } from "../fixtures/appScreen";
import type { FixtureSite } from "../fixtures/fixtureSite";
import type { Browser } from "playwright-core";

import { chromium } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { getBrowserPath } from "../../src/lib/browserFinder";
import { runJob } from "../../src/lib/jobRunner";
import { getStatus, startAppScreen, startFromForm } from "../fixtures/appScreen";
import { startFixtureSite } from "../fixtures/fixtureSite";
import { addSamplePages, makePage } from "../fixtures/sampleSite";

/** Longer than a test waits. */
const NEVER_MS = 120_000;

let browser: Browser;
let site: FixtureSite;
let screen: AppScreen;

beforeAll(async () => {
	browser = await chromium.launch({ executablePath: getBrowserPath("auto") });
});

afterAll(async () => {
	await browser.close();
});

beforeEach(async () => {
	site = await startFixtureSite();
	addSamplePages(site);
	site.add("/endless", makePage("Endless", '<a href="/good.html">Good</a> <a href="/never.html">Never</a>'));
	site.add("/good.html", makePage("Good", ""));
	site.add("/never.html", { delayMs: NEVER_MS, body: "" });
	screen = await startAppScreen(browser, { runJob });
});

afterEach(async () => {
	const mistakes = screen.getMistakes();
	await screen.close();
	await site.close();
	expect(mistakes).toEqual([]);
});

describe("the app's page, with real jobs", () => {
	it("checks a site from the form to the report", async () => {
		const page = await screen.open();
		await startFromForm(page, site.getUrl("/"));
		await page.getByText("links need repair.").waitFor();

		expect(await getStatus(page).textContent()).toBe("Finished");
		const broken = page.locator("section", { has: page.getByRole("heading", { name: /^Broken links/ }) });
		const row = broken.locator(".rows > li", { hasText: "/missing.html" });
		expect(await row.locator(".problem").textContent()).toBe("Page not found (404)");
		expect(await row.locator(".places a").first().getAttribute("href")).toBe(site.getUrl("/"));
		await page.getByRole("heading", { name: /^Links to a missing part/ }).waitFor();

		const popup = page.waitForEvent("popup");
		await page.getByRole("link", { name: "Open the report" }).click();
		const report = await popup;
		await report.getByRole("heading", { name: "Link report" }).waitFor();
		expect(new URL(report.url()).origin).not.toBe(new URL(page.url()).origin);
		expect(await report.evaluate(() => window.opener)).toBeNull();
	});

	it("saves a copy, opens it, and updates it in the same folder", async () => {
		const page = await screen.open();
		await page.getByLabel("Save a copy").check();
		await startFromForm(page, site.getUrl("/"), "Save a copy");
		await page.getByText(/pages and .* files saved/).waitFor();
		const popup = page.waitForEvent("popup");
		await page.getByRole("link", { name: "Open the copy" }).click();
		const copy = await popup;
		await copy.waitForLoadState();
		expect(await copy.title()).toBe("Sample home");

		const address = page.url();
		await page.getByRole("button", { name: "Update this copy" }).click();
		await page.waitForURL((url) => url.href !== address);
		await page.getByText(/pages and .* files saved/).waitFor();
		// The new one took the place of the old one.
		await vi.waitFor(async () => expect(await page.locator(".jobs li").count()).toBe(1), { timeout: 10_000 });
	});

	it("runs two at once, finds a running one after a reload, and stops it with a partial result", async () => {
		const page = await screen.open();
		await startFromForm(page, site.getUrl("/endless"));
		const address = page.url();
		await page.getByRole("button", { name: "New" }).click();
		await startFromForm(page, site.getUrl("/about.html"));
		await page.locator(".verdict-text").waitFor();
		expect(await page.locator(".jobs .badge").allTextContents()).toEqual(["Finished", "Running"]);

		await page.locator(".jobs a").last().click();
		await page.reload();
		expect(page.url()).toBe(address);
		await page
			.getByText(/^[23] of \d addresses done/)
			.first()
			.waitFor();
		await page.getByRole("button", { name: "Stop" }).click();
		await page.getByText("This result is partial:").waitFor();
		expect(await getStatus(page).textContent()).toBe("Stopped early");
		await page.getByText("The check was cancelled before it was done.").waitFor();
		await page.getByRole("link", { name: "Open the partial report" }).waitFor();
		await page.goBack();
		await page.getByRole("heading", { name: "/about.html" }).waitFor();
	});
});

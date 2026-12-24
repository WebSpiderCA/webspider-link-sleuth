import type { AppScreen } from "../fixtures/appScreen";
import type { Browser } from "playwright-core";

import { chromium } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { getBrowserPath } from "../../src/lib/browserFinder";
import { makeCheckResult, makeList, makeResultUrl } from "../fixtures/appResults";
import { startAppScreen, startFromForm } from "../fixtures/appScreen";

let browser: Browser;
let screen: AppScreen;

beforeAll(async () => {
	browser = await chromium.launch({ executablePath: getBrowserPath("auto") });
});

afterAll(async () => {
	await browser.close();
});

beforeEach(async () => {
	screen = await startAppScreen(browser);
});

afterEach(async () => {
	const mistakes = screen.getMistakes();
	await screen.close();
	expect(mistakes).toEqual([]);
});

describe("the app's form", () => {
	it("works with the keyboard alone, and tells a screen reader what happens but not every line", async () => {
		const page = await screen.open();
		await page.keyboard.press("Tab");
		await page.getByRole("link", { name: "Skip to the content" }).press("Enter");
		await page.keyboard.press("Tab");
		await page.keyboard.press("ArrowDown");
		expect(await page.getByLabel("Save a copy").isChecked()).toBe(true);
		await page.keyboard.press("Tab");
		await page.keyboard.type("site.test");
		await page.keyboard.press("Enter");
		const heading = page.getByRole("heading", { level: 1, name: "Copy of site.test" });
		await heading.waitFor();
		expect(await heading.evaluate((element) => element === document.activeElement)).toBe(true);

		screen.getJobs().getRuns()[0].extras.logger.info("a line");
		await page.getByText("Log (1 line)").waitFor();
		expect(await page.locator("#news").textContent()).toBe("Copy of site.test has started.");
		expect(await page.locator("[aria-live], [role=log]").count()).toBe(0);
		await page.keyboard.press("Tab");
		await page.keyboard.press("Tab");
		await page.keyboard.press("Enter");
		await page.locator("#news", { hasText: "was stopped" }).waitFor();
		expect(await heading.evaluate((element) => element === document.activeElement)).toBe(true);
	});

	it("shows each mistake at its field, goes to the first, and keeps the message", async () => {
		const page = await screen.open();
		await page.getByText("More settings").click();
		await page.getByLabel("Pages at once").fill("lots");
		await page.getByText("More settings").click();
		await page.getByLabel("Address of the website").fill("site.test");
		await page.getByRole("button", { name: "Check the links" }).click();
		const field = page.getByLabel("Pages at once");
		expect(await field.evaluate((element) => element === document.activeElement)).toBe(true);
		expect(await field.getAttribute("aria-invalid")).toBe("true");
		await page.getByText("This must be a whole number from 1 to 32.").waitFor();

		// What only the server can know is shown at its field too.
		await field.fill("2");
		await page.getByLabel("Language").fill("not a language");
		await page.getByRole("button", { name: "Check the links" }).click();
		await page.locator("#setting-lang-problem", { hasText: "Language must be" }).waitFor();
		await page.getByLabel("Language").fill("fr");
		await page.getByLabel("The folder's name").fill("a/b");
		await page.getByRole("button", { name: "Check the links" }).click();
		await page.locator("fieldset .field-problem", { hasText: "name" }).waitFor();
		expect(screen.getJobs().getRuns()).toHaveLength(0);
	});

	it("sends what was typed, keeps no secret, and asks for it again", async () => {
		const page = await screen.open();
		await page.getByText("More settings").click();
		await page.getByLabel("Pages at once").fill("7");
		// What is shared stays when the kind of job changes.
		await page.getByLabel("Save a copy").check();
		await page.getByLabel("Check links", { exact: true }).check();
		await page.getByLabel("Headers to send").fill("X-Check: hunter2");
		await startFromForm(page, "https://me:pass1234@site.test/");
		const { plan, end } = screen.getJobs().getRuns()[0];
		expect(plan.options).toMatchObject({ concurrency: 7, headers: { "x-check": "hunter2" } });
		end({ result: makeCheckResult() });
		await page.getByRole("button", { name: "Check again" }).click();

		await page.getByText("Type these again").waitFor();
		expect(await page.getByLabel("Headers to send").inputValue()).toBe("x-check: ");
		expect(await page.getByLabel("Pages at once").inputValue()).toBe("7");
		const kept = await page.evaluate(() => [
			...Object.keys(sessionStorage),
			localStorage.length,
			document.cookie,
			document.documentElement.outerHTML + location.href,
		]);
		expect(kept.slice(0, 3)).toEqual(["webspider-secret", 0, ""]);
		expect(kept[3]).not.toMatch(/hunter2|pass1234/);
	});

	it.each([360, 640, 1920])("fits in a window of %i pixels", async (width) => {
		const page = await screen.open({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
		const getOverflow = (): Promise<number> =>
			page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
		await page.getByText("More settings").click();
		expect(await getOverflow()).toBe(0);
		await startFromForm(page, "site.test");
		const address = `https://site.test/${"very-long-name".repeat(30)}`;
		screen
			.getJobs()
			.getRuns()[0]
			.end({ result: makeCheckResult({ broken: makeList([makeResultUrl(address)]) }) });
		await page.locator(".verdict-text").waitFor();
		expect(await getOverflow()).toBe(0);
	});
});

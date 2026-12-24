import type { Browser } from "playwright-core";

import { chromium } from "playwright-core";
import { afterAll, beforeAll, expect, it } from "vitest";

/**
 * Count the links that have an address. It uses a named inner function on purpose: Playwright sends a function to the
 * page as text, and a runner that rewrites named functions (tsx does) sends text that can't run there.
 * @return The number of links with an address
 */
function countLinksInPage(): number {
	const hasAddress = (link: Element): boolean => link.hasAttribute("href");
	return [...document.querySelectorAll("a")].filter(hasAddress).length;
}

let browser: Browser;

beforeAll(async () => {
	browser = await chromium.launch({ channel: "chrome" });
});

afterAll(async () => {
	await browser?.close();
});

it("runs a function with named inner functions inside a Chrome page", async () => {
	const page = await browser.newPage();
	await page.setContent(`<a href="/one">One</a><a href="/two">Two</a><a>No address</a>`);

	expect(await page.evaluate(countLinksInPage)).toBe(2);
});

import type { AppServerOptions } from "../../src/lib/appServer";
import type { Browser, BrowserContextOptions, Locator, Page } from "playwright-core";
import type { TestApp } from "./appClient";

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect } from "vitest";

import { BUILT_PAGE_DIR } from "../../scripts/bundles";
import { getBrowserPath } from "../../src/lib/browserFinder";
import { startTestApp } from "./appClient";
import { FakeJobs } from "./fakeJobs";

/** What Chrome says when a request fails, which some tests make happen. */
const FAILED_REQUEST_PATTERN = /^Failed to load resource/;

/**
 * AppScreen is a running app, with its page in a real browser. The jobs are fake unless a test wants real ones.
 */
export class AppScreen {
	private browser: Browser;
	private app: TestApp;
	private dir: string;
	private jobs: FakeJobs;
	/** Mistakes of the page: exceptions, errors in its console and breaches of its Content-Security-Policy. */
	private mistakes: string[];

	public constructor(browser: Browser, app: TestApp, dir: string, jobs: FakeJobs) {
		this.browser = browser;
		this.app = app;
		this.dir = dir;
		this.jobs = jobs;
		this.mistakes = [];
	}

	public getApp(): TestApp {
		return this.app;
	}

	/** Get the fake jobs, which a test ends itself. */
	public getJobs(): FakeJobs {
		return this.jobs;
	}

	/**
	 * Open the app as its user does, and wait until it is connected.
	 * @param options The window
	 * @param prepare Does something with the page before it is loaded
	 * @return A promise that resolves to the page
	 */
	public async open(options: BrowserContextOptions = {}, prepare?: (page: Page) => Promise<unknown>): Promise<Page> {
		const page = await (await this.browser.newContext(options)).newPage();
		page.on("pageerror", (err) => this.mistakes.push(String(err)));
		page.on("console", (message) => {
			if (message.type() !== "error" || FAILED_REQUEST_PATTERN.test(message.text())) return;
			this.mistakes.push(message.text());
		});
		await prepare?.(page);
		await page.goto(this.app.getApp().createStartAddress());
		await page.locator("#version", { hasText: "WebSpider" }).waitFor();
		return page;
	}

	/** Stop the app, and remove what it wrote. It resolves to what went wrong in the page. */
	public async close(): Promise<string[]> {
		await Promise.all(this.browser.contexts().map((context) => context.close()));
		await this.app.getApp().stop();
		await rm(this.dir, { recursive: true, force: true, maxRetries: 5 });
		return this.mistakes;
	}
}

/**
 * Give each test of a file an app, and check after it that its page made no mistake.
 * @param onStart Gets the app before the test
 * @param options What is different about the apps. With `runJob`, their jobs are real
 */
export function prepareScreens(onStart: (screen: AppScreen) => void, options: Partial<AppServerOptions> = {}): void {
	let browser: Browser;
	let screen: AppScreen;
	beforeAll(async () => {
		browser = await chromium.launch({ executablePath: getBrowserPath("auto") });
	});
	afterAll(() => browser.close());
	beforeEach(async () => {
		screen = await startAppScreen(browser, options);
		onStart(screen);
	});
	afterEach(async () => {
		expect(await screen.close()).toEqual([]);
	});
}

/** Start the app for one test, which must close it. */
async function startAppScreen(browser: Browser, options: Partial<AppServerOptions>): Promise<AppScreen> {
	const dir = await mkdtemp(join(tmpdir(), "webspider-screen-"));
	const jobs = new FakeJobs();
	const app = await startTestApp(dir, { pageDir: BUILT_PAGE_DIR, runJob: jobs.getRunner(), ...options });
	return new AppScreen(browser, app, dir, jobs);
}

/** Fill in the form's address, and start what is chosen. */
export async function startFromForm(page: Page, address: string, button = "Check the links"): Promise<void> {
	await page.getByLabel("Address of the website").fill(address);
	await page.getByRole("button", { name: button, exact: true }).click();
	await page.getByRole("heading", { level: 1, name: /^(Link check|Copy) of / }).waitFor();
}

/** Get the badge that says how the job on the page goes. */
export function getStatus(page: Page): Locator {
	return page.locator(".status-line .badge");
}

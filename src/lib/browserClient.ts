import type { BrowserCookie, BrowserLaunchOptions, BrowserSession } from "../types/browser";
import type { Browser, BrowserContext, BrowserContextOptions, LaunchOptions, Page } from "playwright-core";

import { chromium } from "playwright-core";

import { resolve } from "node:path";

import { checkProfileDir } from "./browserProfile";
import { waitWithTimeout } from "./cancel";
import { getErrorMessage } from "./errors";
import { addOwnHeaders, applyRequestRules, parseOwnHeaders } from "./requestRules";
import { buildUserAgent } from "./userAgent";

/** The window pages are shown in: a common laptop's. */
const VIEWPORT = { width: 1366, height: 900 };
const DEFAULT_TIMEOUT_MS = 30_000;
/** The first start after a computer starts can be slow, so a short `--timeout` doesn't shorten this. */
const MIN_LAUNCH_TIMEOUT_MS = 30_000;
/** Closing takes a tenth of a second. */
const CLOSE_TIMEOUT_MS = 15_000;

/** Playwright silences only a browser without a window. */
const BROWSER_ARGS = ["--mute-audio"];
/**
 * Playwright's switches that make Chrome ignore the system's store of keys. With them, Chrome can't read the logins in a
 * profile made without them, and may drop them.
 */
const KEY_STORE_ARGS = ["--password-store=basic", "--use-mock-keychain"];

/** What a browser prints when it can't use its sandbox, and what to do about it. */
const NO_SANDBOX_PATTERN = /no usable sandbox|without --no-sandbox/i;
const NO_SANDBOX_HINT =
	" It can't use its sandbox here. On Linux, don't run this as root, and use the Chrome that Google's package installs.";

/** A started browser and the context for the crawl's pages. */
type StartedBrowser = { browser: Browser; context: BrowserContext; userAgent: string };

/**
 * BrowserClient starts and ends the Chrome, Edge or Chromium that shows a crawl's pages.
 */
export class BrowserClient {
	/**
	 * Start a browser for one crawl. When this fails or is cancelled, no browser stays behind.
	 * @param options Which browser, and how it is set up
	 * @return A promise that resolves to the running browser, which the caller must close
	 */
	public async launch(options: BrowserLaunchOptions): Promise<BrowserSession> {
		const { signal } = options;
		const headers = parseOwnHeaders(options.headers ?? {});
		if (options.profileDir) checkProfileDir(options.profileDir);
		signal?.throwIfAborted();

		const { browser, context, userAgent } = await this.startBrowser(options);
		try {
			// Playwright can't be told to stop starting a browser.
			signal?.throwIfAborted();
			await this.setUpContext(context, options, headers);
			signal?.throwIfAborted();
		} catch (err) {
			await this.closeBrowser(browser).catch(() => {
				/* The first error says more, and Playwright ends the browser with this program. */
			});
			throw err;
		}

		let closing: Promise<void> | null = null;
		return {
			context,
			userAgent,
			newPage: () => this.openPage(context, headers, options.isOwnUrl),
			getOwnHeaders: (url) => (options.isOwnUrl(url) ? { ...headers } : {}),
			isRunning: () => browser.isConnected(),
			close: () => (closing ??= this.closeBrowser(browser)),
		};
	}

	/**
	 * Start the browser, with the user's profile or empty.
	 * @param options How it is set up
	 * @return A promise that resolves to the browser
	 */
	private async startBrowser(options: BrowserLaunchOptions): Promise<StartedBrowser> {
		const launchOptions = this.getLaunchOptions(options);
		if (options.profileDir) {
			// A profile's user agent can't be changed after the start.
			const userAgent = options.userAgent ?? (await this.getDefaultUserAgent(launchOptions));
			options.signal?.throwIfAborted();
			const context = await this.runLaunch(options.browserPath, () =>
				chromium.launchPersistentContext(resolve(options.profileDir ?? ""), {
					...launchOptions,
					...this.getContextOptions(options, userAgent),
					ignoreDefaultArgs: KEY_STORE_ARGS,
				}),
			);
			const browser = context.browser();
			// Defensive: only a browser on another device has none.
			if (!browser) throw new Error("The browser started, but it can't be controlled.");
			return { browser, context, userAgent };
		}

		const browser = await this.runLaunch(options.browserPath, () => chromium.launch(launchOptions));
		try {
			const userAgent = options.userAgent ?? buildUserAgent(browser.version());
			const context = await browser.newContext(this.getContextOptions(options, userAgent));
			return { browser, context, userAgent };
		} catch (err) {
			await this.closeBrowser(browser).catch(() => {
				/* The first error says more, and Playwright ends the browser with this program. */
			});
			throw err;
		}
	}

	/**
	 * Get the user agent for a browser, by starting it for a moment without a window or a profile. Asking for its
	 * version with `--version` opens a window on Windows.
	 * @param launchOptions How the browser is started
	 * @return A promise that resolves to the user agent
	 */
	private async getDefaultUserAgent(launchOptions: LaunchOptions): Promise<string> {
		const browser = await this.runLaunch(launchOptions.executablePath ?? "", () =>
			chromium.launch({ ...launchOptions, headless: true }),
		);
		const version = browser.version();
		await this.closeBrowser(browser);
		return buildUserAgent(version);
	}

	/**
	 * Start a browser, and say in one line what went wrong when it doesn't start.
	 * @param browserPath The browser's program
	 * @param launch Starts it
	 * @return A promise that resolves to what `launch` gives
	 */
	private async runLaunch<T>(browserPath: string, launch: () => Promise<T>): Promise<T> {
		try {
			return await launch();
		} catch (err) {
			// Playwright's message goes on with the browser's switches and output.
			const msg = err instanceof Error ? err.message : String(err);
			const [summary] = msg.split(/[\r\n]/, 1);
			const hint = NO_SANDBOX_PATTERN.test(msg) ? NO_SANDBOX_HINT : "";
			throw new Error(`The browser "${browserPath}" didn't start: ${getErrorMessage(summary)}${hint}`, { cause: err });
		}
	}

	/**
	 * Get how the program is started.
	 * @param options The crawl's options
	 * @return Playwright's options
	 */
	private getLaunchOptions(options: BrowserLaunchOptions): LaunchOptions {
		return {
			executablePath: options.browserPath,
			headless: !options.hasWindow,
			timeout: Math.max(MIN_LAUNCH_TIMEOUT_MS, options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
			args: BROWSER_ARGS,
			// Playwright's default is off, and the pages of a crawl are anybody's.
			chromiumSandbox: true,
			// Its own handlers end this program before a report is written. The caller handles these.
			handleSIGINT: false,
			handleSIGTERM: false,
			handleSIGHUP: false,
		};
	}

	/**
	 * Get how the crawl's pages are set up.
	 * @param options The crawl's options
	 * @param userAgent What the browser calls itself
	 * @return Playwright's options
	 */
	private getContextOptions(options: BrowserLaunchOptions, userAgent: string): BrowserContextOptions {
		return {
			userAgent,
			viewport: VIEWPORT,
			locale: options.locale,
			httpCredentials: options.login,
			ignoreHTTPSErrors: options.ignoreHttpsErrors ?? false,
			acceptDownloads: false,
			// One could answer from its cache for a page that is broken on the server.
			serviceWorkers: "block",
		};
	}

	/**
	 * Set time limits, request rules and cookies, and keep a window open.
	 * @param context The browser's context
	 * @param options The crawl's options
	 * @param headers The user's headers
	 * @return A promise that resolves when the context is ready
	 */
	private async setUpContext(
		context: BrowserContext,
		options: BrowserLaunchOptions,
		headers: Record<string, string>,
	): Promise<void> {
		context.setDefaultTimeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
		await applyRequestRules(context, {
			hasHeaders: Object.keys(headers).length > 0,
			blockMedia: options.blockMedia ?? false,
		});
		await this.addCookies(context, options.cookies ?? [], options.startUrls);
		// Chrome ends with its last window. A profile already starts with a page.
		if (options.hasWindow && context.pages().length === 0) await context.newPage();
	}

	/**
	 * Open a page that sends the user's headers to their site.
	 * @param context The browser's context
	 * @param headers The user's headers
	 * @param isOwnUrl Says which addresses get them
	 * @return A promise that resolves to the page
	 */
	private async openPage(
		context: BrowserContext,
		headers: Readonly<Record<string, string>>,
		isOwnUrl: (url: URL) => boolean,
	): Promise<Page> {
		const page = await context.newPage();
		try {
			await addOwnHeaders(page, headers, isOwnUrl);
			return page;
		} catch (err) {
			await page.close().catch(() => {
				/* The first error says more, and the page ends with the browser. */
			});
			throw err;
		}
	}

	/**
	 * Set the user's cookies on each start address's origin.
	 * @param context The browser's context
	 * @param cookies The cookies
	 * @param startUrls The start addresses
	 * @return A promise that resolves when they are set
	 */
	private async addCookies(
		context: BrowserContext,
		cookies: readonly BrowserCookie[],
		startUrls: readonly URL[],
	): Promise<void> {
		const origins = new Set(startUrls.map((url) => url.origin));
		for (const { name, value } of cookies) {
			try {
				await context.addCookies([...origins].map((url) => ({ name, value, url })));
			} catch (err) {
				// Going on would check the site as somebody who isn't logged in. The value may be a secret.
				throw new Error(`The browser refused the cookie "${name}". Check its name and value.`, { cause: err });
			}
		}
	}

	/**
	 * End a browser and all its pages.
	 * @param browser The browser
	 * @return A promise that resolves when it is gone, and rejects when it wouldn't close
	 */
	private async closeBrowser(browser: Browser): Promise<void> {
		await waitWithTimeout(
			browser.close(),
			CLOSE_TIMEOUT_MS,
			`The browser didn't close within ${CLOSE_TIMEOUT_MS / 1000} seconds. It ends with this program.`,
		);
	}
}

import type { BrowserContext, Page } from "playwright-core";

import { waitWithTimeout } from "./cancel";
import { PlaceLimit } from "./placeLimit";

/** Opening and closing a page take well under a second, unless the browser hangs. */
const OPEN_TIMEOUT_MS = 30_000;
const CLOSE_TIMEOUT_MS = 10_000;
/** The wait for what is done before a page closes. It takes milliseconds, unless a script keeps the page busy. */
const BEFORE_CLOSE_TIMEOUT_MS = 1000;

/**
 * PagePool gives each task a new page in the browser, and limits how many are open at once.
 */
export class PagePool {
	private context: Pick<BrowserContext, "newPage">;
	private places: PlaceLimit;
	private signal: AbortSignal | undefined;
	private beforeClose: ((page: Page) => Promise<void>) | undefined;

	/**
	 * Create the pool for one crawl. It opens no page yet.
	 * @param context The browser's context
	 * @param maxPages Most pages to have open at once. Rounded down; anything below 1 counts as 1
	 * @param signal Cancels the crawl: tasks still waiting for a page then fail with its reason
	 * @param beforeClose What to do with each page before it is closed. The page is closed also when this fails
	 */
	public constructor(
		context: Pick<BrowserContext, "newPage">,
		maxPages: number,
		signal?: AbortSignal,
		beforeClose?: (page: Page) => Promise<void>,
	) {
		this.context = context;
		// A task has its place before its page is there, so that no other task takes the same place meanwhile.
		this.places = new PlaceLimit(maxPages, signal);
		this.signal = signal;
		this.beforeClose = beforeClose;
	}

	/**
	 * Run a task with a page of its own, once there is room for one. The page is closed when the task ends, however it
	 * ends: a page used again would go on running the scripts and timers of what it showed before.
	 * @param task The work. It mustn't keep the page, nor wait for another one of this pool
	 * @return A promise that resolves to the task's result when the page is closed
	 */
	public async run<T>(task: (page: Page) => Promise<T>): Promise<T> {
		return this.places.run(() => this.runInPage(task));
	}

	/**
	 * Open a page, run a task with it and close it.
	 * @param task The work
	 * @return A promise that resolves to the task's result
	 */
	private async runInPage<T>(task: (page: Page) => Promise<T>): Promise<T> {
		const opening = this.context.newPage();
		let page: Page;
		try {
			page = await waitWithTimeout(opening, OPEN_TIMEOUT_MS, "The browser didn't open a page.", this.signal);
		} catch (err) {
			// It may still open: close it then.
			void opening
				.then((latePage) => this.closePage(latePage))
				.catch(() => {
					/* It never opened. The caller gets the error. */
				});
			throw err;
		}

		const popups: Page[] = [];
		this.answerPage(page, popups);
		try {
			return await task(page);
		} finally {
			await Promise.all([page, ...popups].map((openPage) => this.closePage(openPage)));
		}
	}

	/**
	 * Answer what a page asks of a person, so that it never waits for one.
	 * @param page The page
	 * @param popups Gets the windows the page opens. They are closed at once
	 */
	private answerPage(page: Page, popups: Page[]): void {
		page.on("dialog", (dialog) => {
			// "Leave this page?" must get a yes, or the page would stay.
			const answer = dialog.type() === "beforeunload" ? dialog.accept() : dialog.dismiss();
			answer.catch(() => {
				/* It closed with its page. */
			});
		});
		page.on("popup", (popup) => {
			popups.push(popup);
			void this.closePage(popup);
		});
	}

	/**
	 * Close a page, busy or crashed ones too.
	 * @param page The page
	 * @return A promise that resolves when it is closed, or when that takes too long. It never rejects
	 */
	private async closePage(page: Page): Promise<void> {
		try {
			if (this.beforeClose) {
				await waitWithTimeout(this.beforeClose(page), BEFORE_CLOSE_TIMEOUT_MS, "The page is too busy.");
			}
		} catch {
			// Closing it is what matters.
		}
		try {
			await waitWithTimeout(page.close(), CLOSE_TIMEOUT_MS, "The page didn't close.");
		} catch {
			// The browser is gone, or closes the page when it ends. What the task found still counts.
		}
	}
}

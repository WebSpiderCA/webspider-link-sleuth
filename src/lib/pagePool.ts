import type { BrowserContext, Page } from "playwright-core";

import { waitOrCancel, waitWithTimeout } from "./cancel";

/** Opening and closing a page take well under a second, unless the browser hangs. */
const OPEN_TIMEOUT_MS = 30_000;
const CLOSE_TIMEOUT_MS = 10_000;

/**
 * PagePool gives each task a new page in the browser, and limits how many are open at once.
 */
export class PagePool {
	private context: Pick<BrowserContext, "newPage">;
	private maxPages: number;
	private signal: AbortSignal | undefined;
	private openCount: number;
	private waiters: Array<() => void>;

	/**
	 * Create the pool for one crawl. It opens no page yet.
	 * @param context The browser's context
	 * @param maxPages Most pages to have open at once. Rounded down; anything below 1 counts as 1
	 * @param signal Cancels the crawl: tasks still waiting for a page then fail with its reason
	 */
	public constructor(context: Pick<BrowserContext, "newPage">, maxPages: number, signal?: AbortSignal) {
		this.context = context;
		// Written this way round so that NaN becomes 1 too.
		this.maxPages = maxPages >= 1 ? Math.floor(maxPages) : 1;
		this.signal = signal;
		this.openCount = 0;
		this.waiters = [];
	}

	/**
	 * Run a task with a page of its own, once there is room for one. The page is closed when the task ends, however it
	 * ends: a page used again would go on running the scripts and timers of what it showed before.
	 * @param task The work. It mustn't keep the page, nor wait for another one of this pool
	 * @return A promise that resolves to the task's result when the page is closed
	 */
	public async run<T>(task: (page: Page) => Promise<T>): Promise<T> {
		await this.takePlace();
		try {
			return await this.runInPage(task);
		} finally {
			this.givePlace();
		}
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
				.then((latePage) => closePage(latePage))
				.catch(() => {
					/* It never opened. The caller gets the error. */
				});
			throw err;
		}

		const popups: Page[] = [];
		answerPage(page, popups);
		try {
			return await task(page);
		} finally {
			await Promise.all([page, ...popups].map((openPage) => closePage(openPage)));
		}
	}

	/**
	 * Wait until there is room for a page, and take it.
	 * @return A promise that resolves when the page may be opened, and rejects with the signal's reason when the crawl
	 * is cancelled
	 */
	private async takePlace(): Promise<void> {
		this.signal?.throwIfAborted();
		if (this.openCount < this.maxPages) {
			// Counted before the page is there, so that no other task takes the same place meanwhile.
			this.openCount++;
			return;
		}
		let takeOver = (): void => {};
		const place = new Promise<void>((resolve) => {
			takeOver = resolve;
		});
		this.waiters.push(takeOver);
		try {
			await waitOrCancel(place, this.signal);
		} catch (err) {
			const index = this.waiters.indexOf(takeOver);
			if (index !== -1) this.waiters.splice(index, 1);
			// It was given the place just as the crawl was cancelled.
			else this.givePlace();
			throw err;
		}
	}

	/** Give a place to the task that has waited longest, or make it free. */
	private givePlace(): void {
		const takeOver = this.waiters.shift();
		if (takeOver) takeOver();
		else this.openCount--;
	}
}

/**
 * Answer what a page asks of a person, so that it never waits for one.
 * @param page The page
 * @param popups Gets the windows the page opens. They are closed at once
 */
function answerPage(page: Page, popups: Page[]): void {
	page.on("dialog", (dialog) => {
		// "Leave this page?" must get a yes, or the page would stay.
		const answer = dialog.type() === "beforeunload" ? dialog.accept() : dialog.dismiss();
		answer.catch(() => {
			/* It closed with its page. */
		});
	});
	page.on("popup", (popup) => {
		popups.push(popup);
		void closePage(popup);
	});
}

/**
 * Close a page, busy or crashed ones too.
 * @param page The page
 * @return A promise that resolves when it is closed, or when that takes too long. It never rejects
 */
async function closePage(page: Page): Promise<void> {
	try {
		await waitWithTimeout(page.close(), CLOSE_TIMEOUT_MS, "The page didn't close.");
	} catch {
		// The browser is gone, or closes the page when it ends. What the task found still counts.
	}
}

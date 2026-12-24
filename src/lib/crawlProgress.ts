import type { CrawlEvent, CrawlListener, CrawlPhase, CrawlProgress, CrawlResult } from "../types/crawl";
import type { Logger } from "../types/logger";

import { getErrorMessage } from "./errors";

/** The shortest time between two progress events: four a second is as many as a person can follow. */
const PROGRESS_INTERVAL_MS = 250;

/**
 * CrawlReporter counts what a crawl does and tells it to a listener: results at once, the counts now and then.
 */
export class CrawlReporter {
	private logger: Logger;
	private listener: CrawlListener | undefined;
	private progress: CrawlProgress;
	private timer: NodeJS.Timeout | null;
	private hasFailed: boolean;

	/**
	 * Create the reporter for one crawl.
	 * @param logger Gets a warning when the listener fails
	 * @param listener Gets the events. Without it, they go nowhere
	 */
	public constructor(logger: Logger, listener?: CrawlListener) {
		this.logger = logger;
		this.listener = listener;
		this.progress = { found: 0, finished: 0, broken: 0, blocked: 0, pagesRead: 0 };
		this.timer = null;
		this.hasFailed = false;
	}

	/** Tell what the crawl does now. */
	public setPhase(phase: CrawlPhase): void {
		this.send({ type: "phase", phase });
	}

	/** Count a newly found address. */
	public addFound(): void {
		this.count({ found: 1 });
	}

	/** Count a page whose links were read. */
	public addPageRead(): void {
		this.count({ pagesRead: 1 });
	}

	/** Tell and count the result of an address. */
	public addResult(result: CrawlResult): void {
		this.send({ type: "result", ...result });
		this.count(getResultCounts(result.status, 1));
	}

	/**
	 * Take a result back, because the address is looked at once more.
	 * @param status The result it had
	 */
	public takeBackResult(status: CrawlResult["status"]): void {
		this.count(getResultCounts(status, -1));
	}

	/** Tell the counts for the last time. Nothing comes after it but another phase. */
	public finish(): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
		this.sendProgress();
	}

	/**
	 * Add to the counts, and tell them soon.
	 * @param changes What to add to each
	 */
	private count(changes: Partial<CrawlProgress>): void {
		for (const [name, change] of Object.entries(changes) as Array<[keyof CrawlProgress, number]>) {
			this.progress[name] += change;
		}
		if (this.timer || !this.listener) return;
		this.timer = setTimeout(() => {
			this.timer = null;
			this.sendProgress();
		}, PROGRESS_INTERVAL_MS);
	}

	/** Tell the counts so far. */
	private sendProgress(): void {
		this.send({ type: "progress", ...this.progress });
	}

	/**
	 * Tell the listener. Its failure isn't the crawl's.
	 * @param event The event
	 */
	private send(event: CrawlEvent): void {
		try {
			this.listener?.(event);
		} catch (err) {
			if (!this.hasFailed) this.logger.warn(`WARN: The crawl's progress couldn't be shown: ${getErrorMessage(err)}`);
			this.hasFailed = true;
		}
	}
}

/**
 * Get what a result adds to the counts.
 * @param status The result
 * @param change 1 to add it, -1 to take it back
 * @return The changes
 */
function getResultCounts(status: CrawlResult["status"], change: number): Partial<CrawlProgress> {
	return {
		finished: change,
		broken: status === "broken" ? change : 0,
		blocked: status === "blocked" ? change : 0,
	};
}

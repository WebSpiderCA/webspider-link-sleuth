import { sleep } from "./cancel";

/** What is known about one site. */
type Site = {
	/** The delay its robots.txt asks for, in milliseconds. */
	crawlDelayMs: number;
	/** When the latest request started, on the injected clock, or null before the first one. */
	lastStartAt: number | null;
	/** Until when no request may start, on the injected clock. */
	pausedUntil: number;
	/** Resolves when the latest waiter has had its turn, or has been cancelled. */
	turn: Promise<void>;
};

type SiteDelayOptions = {
	/** Cancels the crawl. */
	signal?: AbortSignal;
	/** The time in milliseconds, from any starting point. Tests replace it. */
	getNow?: () => number;
	/** Waits. Tests replace it. */
	sleep?: typeof sleep;
};

/**
 * SiteDelay keeps a shortest time between the starts of two requests to one site. A site is a host name: its ports and
 * its http and https addresses share the delay.
 */
export class SiteDelay {
	private delayMs: number;
	private signal: AbortSignal | undefined;
	private getNow: () => number;
	private sleep: typeof sleep;
	private sites: Map<string, Site>;

	/**
	 * Create the delays for one crawl.
	 * @param delayMs Shortest time between two request starts, in milliseconds (`--delay`)
	 * @param options What cancels the crawl, and the clock and sleep to use
	 */
	public constructor(delayMs: number, options: SiteDelayOptions = {}) {
		this.delayMs = delayMs;
		this.signal = options.signal;
		// Not Date.now(): that jumps when the computer's clock is set, which would stall the crawl.
		this.getNow = options.getNow ?? ((): number => performance.now());
		this.sleep = options.sleep ?? sleep;
		this.sites = new Map<string, Site>();
	}

	/**
	 * Raise a site's delay to what its robots.txt asks for. It holds for every request that hasn't started yet.
	 * @param url An address on the site
	 * @param crawlDelayMs The delay in milliseconds. One shorter than the present delay changes nothing
	 */
	public setCrawlDelay(url: URL, crawlDelayMs: number): void {
		const site = this.getSite(url);
		site.crawlDelayMs = Math.max(site.crawlDelayMs, crawlDelayMs);
	}

	/**
	 * Let no request to a site start for a while. It holds for every request that hasn't started yet.
	 * @param url An address on the site
	 * @param ms How long from now, in milliseconds. A pause that ends earlier than the present one changes nothing
	 */
	public pause(url: URL, ms: number): void {
		const site = this.getSite(url);
		site.pausedUntil = Math.max(site.pausedUntil, this.getNow() + ms);
	}

	/**
	 * Count a request from now on, instead of from when it was let go: the browser can take a while to send one. It holds
	 * for every request that hasn't started yet.
	 * @param url The address requested
	 */
	public noteStart(url: URL): void {
		this.getSite(url).lastStartAt = this.getNow();
	}

	/**
	 * Wait until a request may start. Requests to one site start in the order they asked.
	 * @param url The address to request
	 * @return A promise that resolves when the request may start, and rejects with the signal's reason when the crawl is
	 * cancelled
	 */
	public async wait(url: URL): Promise<void> {
		const site = this.getSite(url);
		const ownTurn = site.turn.then(() => this.takeTurn(site));
		site.turn = ownTurn.catch(() => {
			/* The caller below gets the error; the next in line goes on. */
		});
		await ownTurn;
		// The crawl may have been cancelled just as the turn ended.
		this.signal?.throwIfAborted();
	}

	/**
	 * Sleep until the site's delay has passed, then record the start of a request.
	 * @param site The site, with no other turn running
	 * @return A promise that resolves when the request may start
	 */
	private async takeTurn(site: Site): Promise<void> {
		this.signal?.throwIfAborted();
		// Again after each sleep: a timer can end a little early, and `setCrawlDelay` or `noteStart` may have been called.
		for (let waitMs = this.getWaitMs(site); waitMs > 0; waitMs = this.getWaitMs(site)) {
			await this.sleep(waitMs, this.signal);
		}
		site.lastStartAt = this.getNow();
	}

	/**
	 * Get the time left until the site's next request may start.
	 * @param site The site
	 * @return Whole milliseconds, 0 or less when it may start now
	 */
	private getWaitMs(site: Site): number {
		const nextStartAt =
			site.lastStartAt === null ? -Infinity : site.lastStartAt + Math.max(this.delayMs, site.crawlDelayMs);
		return Math.ceil(Math.max(nextStartAt, site.pausedUntil) - this.getNow());
	}

	/**
	 * Get what is known about an address's site, starting it the first time.
	 * @param url An address on the site
	 * @return The site
	 */
	private getSite(url: URL): Site {
		let site = this.sites.get(url.hostname);
		if (!site) {
			site = { crawlDelayMs: 0, lastStartAt: null, pausedUntil: -Infinity, turn: Promise.resolve() };
			this.sites.set(url.hostname, site);
		}
		return site;
	}
}

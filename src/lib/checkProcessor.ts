import type { CheckOptions, CrawlListener } from "../types/crawl";
import type { Logger } from "../types/logger";
import type { CheckReport, CheckReportFiles, CheckReportOptions } from "../types/report";
import type { CrawlScope } from "./crawlScope";
import type { MailResolver } from "./mailChecker";
import type { CrawlFindings } from "./siteChecker";

import { buildCheckReport } from "./checkReport";
import { CrawlReporter } from "./crawlProgress";
import { parseCrawlScope } from "./crawlScope";
import { startCrawl } from "./crawlSession";
import { formatDuration, formatQuantity } from "./format";
import { createMailResolver, MailChecker } from "./mailChecker";
import { checkReportFolder, writeCheckReport } from "./reportWriter";
import { SiteChecker } from "./siteChecker";
import { getUrlKey } from "./url";

type CheckProcessorOptions = {
	/** Cancels the check. The report then has what was found so far. */
	signal?: AbortSignal;
	/** Gets the progress. It must return at once. */
	onEvent?: CrawlListener;
	/** What looks up the domains of mail links. Tests replace it. */
	mailResolver?: MailResolver;
};

/** A finished check. */
export type CheckOutcome = { report: CheckReport; files: CheckReportFiles };

/**
 * CheckProcessor checks a site's links from start to end: the settings, the report's folder, the crawl and the report.
 */
export class CheckProcessor {
	private logger: Logger;
	private options: CheckOptions;
	private signal: AbortSignal | undefined;
	private mailResolver: MailResolver | undefined;
	private reporter: CrawlReporter;

	/**
	 * Create the processor for one check.
	 * @param logger Gets what the user should know while it runs
	 * @param options The check's settings
	 * @param extras What cancels it, who gets its progress, and what looks up domains
	 */
	public constructor(logger: Logger, options: CheckOptions, extras: CheckProcessorOptions = {}) {
		this.logger = logger;
		this.options = options;
		this.signal = extras.signal;
		this.mailResolver = extras.mailResolver;
		this.reporter = new CrawlReporter(logger, extras.onEvent);
	}

	/**
	 * Check the site and write the report.
	 * @return A promise that resolves to the report and its files, also when the check was cancelled or stopped by a
	 * failure: `report.stopReason` tells. It rejects when there is nothing to report, because a setting is wrong, the
	 * folder can't be written, or the browser didn't start or was cancelled before it had; and when a file of the report
	 * couldn't be written
	 */
	public async runCheckAction(): Promise<CheckOutcome> {
		const scope = parseCrawlScope(this.options);
		await checkReportFolder(this.options.outputDir);
		const startedAt = new Date();
		const startedMs = performance.now();
		const findings = await this.processSite(scope);
		const durationMs = Math.round(performance.now() - startedMs);

		this.reporter.setPhase("writing");
		const report = buildCheckReport({
			...findings,
			startUrls: scope.getStartUrls().map(getUrlKey),
			startedAt: startedAt.toISOString(),
			// Not the clock again: it may have been set meanwhile.
			finishedAt: new Date(startedAt.getTime() + durationMs).toISOString(),
			durationMs,
			options: getReportOptions(this.options),
		});
		const files = await writeCheckReport(this.options.outputDir, report);
		const { total, broken, blocked, brokenAnchors } = report.summary;
		this.logger.info(
			`Checked ${formatQuantity(total, "address", "addresses")} in ${formatDuration(durationMs)}: ` +
				`${broken} broken, ${blocked} blocked, ${formatQuantity(brokenAnchors, "broken anchor")}.`,
		);
		return { report, files };
	}

	/**
	 * Start the browser, crawl the site, and end the browser.
	 * @param scope Where the crawl starts, and what belongs to the site
	 * @return A promise that resolves to what was found
	 */
	private async processSite(scope: CrawlScope): Promise<CrawlFindings> {
		const { options, logger, reporter, signal } = this;
		reporter.setPhase("starting");
		const session = await startCrawl(scope, options, logger, signal);
		try {
			reporter.setPhase("crawling");
			const resolver = options.checkMailto ? (this.mailResolver ?? createMailResolver()) : undefined;
			const mailChecker = new MailChecker({ resolver, signal: session.signal });
			return await new SiteChecker({ session, scope, mailChecker, reporter, logger }, options).runCrawl();
		} finally {
			reporter.finish();
			await session.close();
		}
	}
}

/**
 * Pick the settings a report shows. One by one, so that a new one that holds a secret isn't in it by accident.
 * @param options The check's settings
 * @return The settings without header and cookie values, the user agent and paths
 */
function getReportOptions(options: CheckOptions): CheckReportOptions {
	return {
		depth: options.depth,
		concurrency: options.concurrency,
		delayMs: options.delayMs,
		timeoutMs: options.timeoutMs,
		waitMs: options.waitMs,
		maxUrls: options.maxUrls,
		include: [...options.include],
		exclude: [...options.exclude],
		sameDomain: options.sameDomain,
		ignoreRobots: options.ignoreRobots,
		ignoreHttpsErrors: options.ignoreHttpsErrors,
		noExternal: options.noExternal,
		checkAnchors: options.checkAnchors,
		checkMailto: options.checkMailto,
		blockMedia: options.blockMedia,
		headed: options.hasWindow,
		browser: options.browser.name,
		lang: options.lang,
	};
}

import type { CrawlListener } from "../types/crawl";
import type { Logger } from "../types/logger";
import type { MirrorManifest, MirrorOptions, MirrorOutcome, MirrorSkipped } from "../types/mirror";
import type { CrawlScope } from "./crawlScope";
import type { OpenNewFile } from "./downloadStore";
import type { MirrorFolder } from "./mirrorFolder";
import type { MirrorFindings } from "./siteMirror";

import { CrawlReporter } from "./crawlProgress";
import { parseCrawlScope } from "./crawlScope";
import { startCrawl } from "./crawlSession";
import { DownloadStore } from "./downloadStore";
import { getErrorMessage } from "./errors";
import { formatBytes, formatDuration, formatQuantity } from "./format";
import { countLinks, MirrorFinisher } from "./mirrorFinisher";
import { getOldFiles, openMirrorFolder } from "./mirrorFolder";
import { buildFirstManifest, buildManifest } from "./mirrorManifest";
import { SiteMirror } from "./siteMirror";
import { getUrlKey } from "./url";

type MirrorProcessorOptions = {
	/** Cancels the crawl. What was saved by then becomes a working copy. */
	signal?: AbortSignal;
	/** Gets the progress. It must return at once. */
	onEvent?: CrawlListener;
	/** Opens the temporary files. Tests replace it, to fill up the disk. */
	openFile?: OpenNewFile;
};

/** When a mirror started, on the calendar and on `performance.now()`'s clock. */
type MirrorStart = Parameters<typeof buildManifest>[0] & { startedMs: number };

/**
 * MirrorProcessor makes a copy of a site from start to end: the settings, the folder, the crawl, and the finished copy.
 */
export class MirrorProcessor {
	private logger: Logger;
	private options: MirrorOptions;
	private signal: AbortSignal | undefined;
	private openFile: OpenNewFile | undefined;
	private reporter: CrawlReporter;

	/**
	 * Create the processor for one mirror.
	 * @param logger Gets what the user should know while it runs
	 * @param options The mirror's settings
	 * @param extras What cancels it, who gets its progress, and what opens files
	 */
	public constructor(logger: Logger, options: MirrorOptions, extras: MirrorProcessorOptions = {}) {
		this.logger = logger;
		this.options = options;
		this.signal = extras.signal;
		this.openFile = extras.openFile;
		this.reporter = new CrawlReporter(logger, extras.onEvent);
	}

	/**
	 * Mirror the site.
	 * @return A promise that resolves to what was saved, also when the mirror was cancelled or stopped by a failure:
	 * `manifest.stopReason` tells. It rejects when there is nothing to show, because a setting is wrong, the folder can't
	 * be used, or the browser didn't start or was cancelled before it had; and when `mirror.json` couldn't be written
	 */
	public async runMirrorAction(): Promise<MirrorOutcome> {
		const scope = parseCrawlScope(this.options);
		const { outputDir, skipExisting, maxFileBytes, maxTotalBytes } = this.options;
		const folder = await openMirrorFolder(outputDir, skipExisting);
		try {
			const start = {
				startUrls: scope.getStartUrls().map(getUrlKey),
				startedAt: new Date(),
				startedMs: performance.now(),
				options: this.options,
			};
			const { openFile } = this;
			const store = new DownloadStore(folder.getWorkFolder(), { maxFileBytes, maxTotalBytes, openFile });
			const findings = await this.processSite(scope, folder, store, start);
			this.reporter.setPhase("writing");
			return await this.finalizeMirror(findings, folder, store, start);
		} finally {
			try {
				await folder.close();
			} catch (err) {
				this.logger.warn(`WARN: Temporary files are left in '${folder.getWorkFolder()}': ${getErrorMessage(err)}`);
			}
		}
	}

	/**
	 * Start the browser, crawl the site, and end the browser.
	 * @param scope Where the crawl starts, and what belongs to the site
	 * @param folder The folder of the copy
	 * @param store Keeps the files until they are named
	 * @param start When the mirror started
	 * @return A promise that resolves to what was saved
	 */
	private async processSite(
		scope: CrawlScope,
		folder: MirrorFolder,
		store: DownloadStore,
		start: MirrorStart,
	): Promise<MirrorFindings> {
		const { options, logger, reporter, signal } = this;
		reporter.setPhase("starting");
		const session = await startCrawl(scope, options, logger, signal);
		try {
			// From here on, a computer that is switched off leaves a folder that says it is unfinished. A copy that is there
			// already stays as it is until this one is ready.
			if (!folder.getPrevious()) await folder.writeManifest(buildFirstManifest(start));
			reporter.setPhase("crawling");
			return await new SiteMirror({ session, scope, store, reporter, logger }, options).runCrawl();
		} finally {
			reporter.finish();
			await session.close();
		}
	}

	/**
	 * Make a working copy of what was saved, and write its manifest.
	 * @param findings What was saved, and how the crawl ended
	 * @param folder The folder of the copy
	 * @param store Has the files
	 * @param start When the mirror started
	 * @return A promise that resolves to the outcome. It rejects when the manifest can't be written
	 */
	private async finalizeMirror(
		findings: MirrorFindings,
		folder: MirrorFolder,
		store: DownloadStore,
		start: MirrorStart,
	): Promise<MirrorOutcome> {
		const { logger } = this;
		const previous = folder.getPrevious();
		const finisher = new MirrorFinisher(folder, store, this.options);
		// An early end mustn't cost the user a finished copy.
		const isKept = (stopReason: MirrorManifest["stopReason"]): boolean =>
			stopReason !== null && previous?.isFinished === true;
		const saved = isKept(findings.stopReason) ? [] : findings.saved;
		const mirror = await finisher.prepareFiles({ ...findings, saved });
		// Before anything else is written: on a disk that has failed, that may fail too, and its error would be the only one.
		let isErrorLogged = false;
		const logStopError = (): void => {
			if (mirror.stopError === null || isErrorLogged) return;
			isErrorLogged = true;
			logger.error(`ERROR: ${mirror.stopError} The mirror is incomplete.`);
		};
		logStopError();
		// Asked again after the files are placed: the disk can fail then too.
		const getStopReason = (): MirrorManifest["stopReason"] =>
			mirror.stopError === null ? findings.stopReason : "failed";

		const isOldCopyKept = isKept(getStopReason());
		if (isOldCopyKept) mirror.files = [];
		const skipped = [...findings.skipped, ...(isOldCopyKept ? getStopped(findings) : mirror.skipped)];
		const build = (state: MirrorManifest["state"], oldFiles: MirrorManifest["oldFiles"]): MirrorManifest => {
			const { hasMoreSkipped, isTruncated } = findings;
			const { files } = mirror;
			const result = {
				state,
				stopReason: getStopReason(),
				stopError: findings.stopError ?? mirror.stopError,
				entries: files.map(({ entry }) => entry),
				errors: [...findings.errors, ...mirror.errors],
				skipped,
				hasMoreSkipped,
				oldFiles,
				...countLinks(files),
				truncated: isTruncated || store.isFull(),
			};
			return buildManifest(start, result, Math.round(performance.now() - start.startedMs));
		};

		const oldFiles = previous?.files ?? [];
		if (isOldCopyKept) {
			logger.warn("WARN: The mirror ended early, so the finished copy in the folder stays as it was.");
		} else {
			// The files that are about to come and those that are there now: whatever happens next, all are known as ours.
			await finisher.placeFiles(mirror, (replaced) =>
				folder.writeManifest(build("unfinished", [...oldFiles, ...replaced])),
			);
		}
		const relPaths = mirror.files.map(({ entry }) => entry.relPath);
		const manifest = build(
			getStopReason() === null ? "finished" : "unfinished",
			isOldCopyKept ? oldFiles : getOldFiles(previous, relPaths),
		);
		logStopError();
		if (!isOldCopyKept) await folder.writeManifest(manifest);
		if (!isOldCopyKept) this.reportEnd(manifest);

		const homePath = isOldCopyKept ? undefined : mirror.savedPaths.get(start.startUrls[0]);
		return {
			manifest,
			manifestPath: folder.getManifestPath(),
			homePath: homePath === undefined ? null : folder.getFullPath(homePath),
			isOldCopyKept,
		};
	}

	/**
	 * Say in one line what was saved, and what wasn't.
	 * @param manifest The finished manifest
	 */
	private reportEnd({ summary, durationMs }: MirrorManifest): void {
		const { pages, assets, bytes, errors, blocked, skipped } = summary;
		this.logger.info(
			`Saved ${formatQuantity(pages, "page")} and ${formatQuantity(assets, "file")} (${formatBytes(bytes)}) ` +
				`in ${formatDuration(durationMs)}: ` +
				`${errors} failed, ${blocked} blocked, ${skipped} skipped.`,
		);
	}
}

/** List the files that were saved, but not put in the folder. */
function getStopped({ saved }: MirrorFindings): MirrorSkipped[] {
	return saved.map(({ item }) => ({ url: item.url, reason: "stopped" }));
}

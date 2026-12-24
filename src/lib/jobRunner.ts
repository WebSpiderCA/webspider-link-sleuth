import type { JobResult } from "../types/app";
import type { CrawlListener } from "../types/crawl";
import type { Logger } from "../types/logger";
import type { StopReason } from "../types/report";
import type { JobPlan } from "./jobRequest";

import { basename } from "node:path";

import { CheckProcessor } from "./checkProcessor";
import { getCheckResult, getMirrorResult } from "./jobResults";
import { MirrorProcessor } from "./mirrorProcessor";

export type JobExtras = {
	logger: Logger;
	/** Cancels the job. */
	signal: AbortSignal;
	/** Gets the progress. */
	onEvent: CrawlListener;
	/** Takes the job's own secrets out of a message. */
	hideSecrets: (text: string) => string;
};

/** What a job gave. */
export type JobEnd = {
	result: JobResult;
	/** Null when it ran to its end. */
	stopReason: StopReason | null;
	/** What went wrong, when the reason is "failed". */
	stopError: string | null;
	/** The names of the report's files in the job's folder, the HTML report first. None for a mirror. */
	fileNames: string[];
	/** Whether the folder has a page to open. */
	hasPage: boolean;
};

/** Does a job's work. Tests replace it. */
export type RunJob = (plan: JobPlan, extras: JobExtras) => Promise<JobEnd>;

/**
 * Run a job from start to end.
 * @param plan What to do, and with which settings
 * @param extras What cancels it, and who hears of it
 * @return A promise that resolves to what it gave, also when it was cancelled or stopped by a failure after it had
 * something to show. It rejects when there is nothing to show
 */
export async function runJob(plan: JobPlan, { logger, signal, onEvent, hideSecrets }: JobExtras): Promise<JobEnd> {
	if (plan.mode === "check") {
		const { report, files } = await new CheckProcessor(logger, plan.options, { signal, onEvent }).runCheckAction();
		const { html, json, csv, broken, sitemap, moreSitemaps } = files;
		return {
			result: getCheckResult(report, hideSecrets),
			stopReason: report.stopReason,
			stopError: report.stopError,
			fileNames: [html, csv, broken, sitemap, ...moreSitemaps, json].map((path) => basename(path)),
			hasPage: true,
		};
	}
	const outcome = await new MirrorProcessor(logger, plan.options, { signal, onEvent }).runMirrorAction();
	const { manifest, homePath, isOldCopyKept } = outcome;
	return {
		result: getMirrorResult(outcome, hideSecrets),
		stopReason: manifest.stopReason,
		stopError: manifest.stopError,
		fileNames: [],
		hasPage: homePath !== null || isOldCopyKept || manifest.summary.pages > 0,
	};
}

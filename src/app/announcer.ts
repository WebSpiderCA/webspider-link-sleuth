import type { JobStatus, JobView } from "../types/app";
import type { AppState } from "./appStore";

import { getJobTitle, getProgressText } from "./jobTexts";

/** The shortest time between two reports of progress. The status is told at once. */
const PROGRESS_INTERVAL_MS = 30_000;

/** What is said when a job gets a status. "stopping" says that a button worked. */
const STATUS_SENTENCES: Readonly<Record<JobStatus, string>> = {
	queued: "is waiting for its turn",
	running: "has started",
	stopping: "is stopping",
	finished: "is finished",
	cancelled: "was stopped",
	failed: "failed",
};

/**
 * Announcer decides what a screen reader hears of jobs: each change of status, and now and then how far the shown one is.
 */
export class Announcer {
	private statuses: Map<string, JobStatus> | null;
	private toldAt: number;

	/** Create the announcer, which knows no job yet. */
	public constructor() {
		this.statuses = null;
		this.toldAt = 0;
	}

	/**
	 * Get what to say.
	 * @param state What the page shows
	 * @param now The time in milliseconds, on any clock
	 * @return The sentences, or null when there is nothing new
	 */
	public getNews({ jobs, info, shown }: Pick<AppState, "jobs" | "info" | "shown">, now: number): string | null {
		if (info === null) return null;
		const known = this.statuses;
		this.statuses = new Map(jobs.map(({ id, status }) => [id, status]));
		// The first list isn't news.
		if (known === null) return null;
		const changed = jobs.filter(({ id, status }) => known.get(id) !== status);
		if (changed.length) {
			this.toldAt = now;
			return changed.map((job) => `${getJobTitle(job)} ${STATUS_SENTENCES[job.status]}.`).join(" ");
		}
		const job = jobs.find(({ id }) => id === shown?.id);
		if (!job || !isCounting(job) || now - this.toldAt < PROGRESS_INTERVAL_MS) return null;
		this.toldAt = now;
		return `${getProgressText(job)}.`;
	}
}

/** Check whether a job's numbers still change. */
function isCounting({ status, progress }: JobView): boolean {
	return status === "running" && progress.found > 0;
}

import type { CheckResult, JobMode, JobStatus, JobView, MirrorResult } from "../types/app";
import type { CrawlPhase } from "../types/crawl";

import { formatBytes, formatDuration, formatQuantity } from "../lib/format";

/** How something looks: as good, bad, uncertain, or only as information. */
export type Tone = "good" | "bad" | "warn" | "info";

/** What a job's status is called, and how it looks. */
export const STATUS_TEXTS: Readonly<Record<JobStatus, { label: string; tone: Tone }>> = {
	queued: { label: "Waiting", tone: "info" },
	running: { label: "Running", tone: "info" },
	stopping: { label: "Stopping", tone: "warn" },
	finished: { label: "Finished", tone: "good" },
	cancelled: { label: "Stopped early", tone: "warn" },
	failed: { label: "Failed", tone: "bad" },
};

/** A day and a time in the way of the reader's own country. Kept, because making it is slow and lists are drawn often. */
const TIME_FORMAT = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** What a job is doing, for each kind. */
const PHASE_TEXTS: Readonly<Record<JobMode, Record<CrawlPhase, string>>> = {
	check: { starting: "Starting the browser", crawling: "Checking links", writing: "Writing the report" },
	mirror: { starting: "Starting the browser", crawling: "Saving pages and files", writing: "Finishing the copy" },
};

/**
 * Write a number with commas between its thousands.
 * @param count The number
 * @return Such as "12,345"
 */
export function formatCount(count: number): string {
	return count.toLocaleString("en");
}

/** Write a number with what it counts, such as "1 page" or "1,200 pages". */
export function countThings(count: number, singular: string, plural?: string): string {
	return formatQuantity(count, singular, plural).replace(/^\d+/, formatCount(count));
}

/**
 * Write a time in the way of the reader's own country.
 * @param iso An ISO 8601 time
 * @return The day and the time, or "" when it can't be read
 */
export function formatTime(iso: string): string {
	const time = new Date(iso);
	return Number.isNaN(time.getTime()) ? "" : TIME_FORMAT.format(time);
}

/** Get a site's name from its address, with the folder when the job starts in one. */
export function getSiteName(address: string): string {
	if (!URL.canParse(address)) return address;
	const { host, pathname } = new URL(address);
	return host + (pathname === "/" ? "" : pathname);
}

/**
 * Get what a job is called.
 * @param job The job
 * @return Such as "Link check of example.com"
 */
export function getJobTitle({ mode, startUrls }: Pick<JobView, "mode" | "startUrls">): string {
	const names = [...new Set(startUrls.map(getSiteName))];
	const more = names.length > 1 ? ` and ${names.length - 1} more` : "";
	return `${mode === "check" ? "Link check" : "Copy"} of ${names[0] ?? "a website"}${more}`;
}

/** Say what a job is doing. */
export function getPhaseText({ mode, status, phase }: Pick<JobView, "mode" | "status" | "phase">): string {
	if (status === "queued") return "Waiting for its turn";
	if (status === "stopping") return "Stopping. What was found so far is being written";
	return PHASE_TEXTS[mode][phase ?? "starting"];
}

/** Say how far a job is. */
export function getProgressText({ mode, progress }: Pick<JobView, "mode" | "progress">): string {
	const { finished, found, broken, blocked } = progress;
	const parts = [`${formatCount(finished)} of ${countThings(found, "address", "addresses")} done`];
	if (broken) parts.push(mode === "check" ? `${formatCount(broken)} broken` : `${formatCount(broken)} not saved`);
	if (blocked) parts.push(`${formatCount(blocked)} blocked`);
	return parts.join(", ");
}

/** What a job's result comes down to. */
export type Verdict = { text: string; tone: Tone };

/**
 * Say what a check found, in one sentence.
 * @param result The check's result
 * @return The sentence, and how it looks
 */
export function getCheckVerdict(result: CheckResult): Verdict {
	const { summary } = result;
	const count = summary.broken + summary.brokenAnchors + summary.invalidLinks;
	const isPartial = result.partialReasons.length > 0;
	if (count) {
		const soFar = isPartial ? " so far" : "";
		return { text: `${countThings(count, "link needs", "links need")} repair${soFar}.`, tone: "bad" };
	}
	// No page was read, so nothing can be said about the links. A start page that is a file, such as a PDF, has none.
	const hasReadNothing = summary.pagesCrawled + summary.assetsChecked === 0;
	if (hasReadNothing || summary.ok + summary.redirect === 0) return { text: "No page could be checked.", tone: "warn" };
	if (isPartial) return { text: "No broken links found, but not everything could be checked.", tone: "warn" };
	if (summary.blocked) {
		return { text: "No broken links found. Some links couldn't be checked.", tone: "warn" };
	}
	return { text: "No broken links found.", tone: "good" };
}

/**
 * Say what a copy came to, in one sentence.
 * @param result The copy's result
 * @return The sentence, and how it looks
 */
export function getMirrorVerdict({ summary, stopReason, isOldCopyKept }: MirrorResult): Verdict {
	if (isOldCopyKept)
		return { text: "The update didn't finish. Your earlier copy is still there, unchanged.", tone: "warn" };
	if (summary.pages + summary.assets === 0) return { text: "Nothing could be saved.", tone: "bad" };
	const saved = `${countThings(summary.pages, "page")} and ${countThings(summary.assets, "file")} saved`;
	const text = `${saved}, ${formatBytes(summary.bytes)}.`;
	if (stopReason) return { text: `The copy isn't complete. ${text}`, tone: "warn" };
	return { text, tone: summary.errors + summary.blocked > 0 || summary.truncated ? "warn" : "good" };
}

/** Say why a copy isn't complete: one sentence for each reason. */
export function getMirrorNotes({ summary, stopReason, stopError, isOldCopyKept }: MirrorResult): string[] {
	const notes: string[] = [];
	if (stopReason === "cancelled") notes.push("It was stopped before it was done.");
	if (stopReason === "failed") notes.push(`Something went wrong: ${stopError ?? "unknown error"}`);
	if (isOldCopyKept) notes.push("The numbers below are of the update that didn't finish.");
	if (summary.truncated) {
		notes.push('It reached a limit ("Address limit" or "Most to save in all"), so some was left out.');
	}
	return notes;
}

/**
 * Say when a job was, and how long it took.
 * @param job The job
 * @param now The time now, in milliseconds. For a job that runs
 * @return Such as "2 Jan 2026, 14:05, took 2m 5s"
 */
export function getTimeText({ createdAt, startedAt, endedAt }: JobView, now: number): string {
	const start = formatTime(startedAt ?? createdAt);
	if (startedAt === null) return start;
	const end = endedAt === null ? now : Date.parse(endedAt);
	// Whole seconds: a clock that shows hundredths can't be read.
	const seconds = Math.max(0, Math.round((end - Date.parse(startedAt)) / 1000));
	const duration = formatDuration(seconds * 1000).replace(/\.\d+s$/, "s");
	return `${start}, ${endedAt === null ? "running for" : "took"} ${seconds ? duration : "less than a second"}`;
}

import type {
	AppEventData,
	JobDetail,
	JobLogLine,
	JobMode,
	JobResult,
	JobStatus,
	JobView,
	ResultLinks,
} from "../types/app";
import type { CrawlEvent, CrawlResult } from "../types/crawl";
import type { StopReason } from "../types/report";
import type { JobPlan } from "./jobRequest";
import type { JobEnd, JobExtras } from "./jobRunner";
import type { SavedJob } from "./jobStore";

import { randomBytes } from "node:crypto";

import { getErrorMessage } from "./errors";
import { MAX_LIST_ITEMS } from "./jobResults";
import { createSecretHider } from "./jobSecrets";
import { END_STATUSES } from "./jobStore";
import { cleanLine } from "./logger";
import { getFolderKey } from "./outputPlaces";

const ID_BYTES = 8;
/** The newest lines of the log that are kept. */
const MAX_LOG_LINES = 500;
/** The status a job ends with, by why it stopped. */
const STOP_STATUSES: Readonly<Record<StopReason, JobStatus>> = { cancelled: "cancelled", failed: "failed" };
const UNKNOWN_STOP = "It stopped early.";
const CANCEL_TEXT = "The job was cancelled.";

/** What a job has while it hasn't ended. All of it is dropped then, the secrets included. */
type ActiveParts = { plan: JobPlan; hideSecrets: (text: string) => string; stopper: AbortController };

/**
 * AppJob is one check or mirror: how far it is, what it said and what it found. It tells every change to its listener.
 */
export class AppJob {
	private view: JobView;
	private log: JobLogLine[];
	/** By address: the first ones that are broken or blocked. */
	private problems: Map<string, CrawlResult>;
	private result: JobResult | null;
	private fileNames: string[];
	private hasPage: boolean;
	private active: ActiveParts | null;
	private publish: (data: AppEventData) => void;

	/**
	 * Create a job from what is known of it. `createJob` and `restoreJob` do that.
	 * @param saved What to show of it
	 * @param active What it needs to run, or null when it has ended
	 * @param publish Gets every change
	 */
	public constructor(saved: SavedJob, active: ActiveParts | null, publish: (data: AppEventData) => void) {
		this.view = saved.view;
		this.log = saved.log;
		this.problems = new Map<string, CrawlResult>();
		this.result = saved.result;
		this.fileNames = saved.fileNames;
		this.hasPage = saved.hasPage;
		this.active = active;
		this.publish = publish;
	}

	/** Get the job's id. */
	public getId(): string {
		return this.view.id;
	}

	/** Get what the job does. */
	public getMode(): JobMode {
		return this.view.mode;
	}

	/** Get the full path of its folder. */
	public getFolder(): string {
		return this.view.folder;
	}

	/** Get what to compare to know whether two jobs have the same folder. */
	public getFolderKey(): string {
		return getFolderKey(this.view.folder);
	}

	/** Get how far it is. */
	public getStatus(): JobStatus {
		return this.view.status;
	}

	/** Check whether the job has ended, one way or another. */
	public hasEnded(): boolean {
		return END_STATUSES.has(this.view.status);
	}

	/** Check whether it uses the app's own browser profile. */
	public isKeepingLogins(): boolean {
		return this.view.settings.keepLogins;
	}

	/** Check whether its result took the place of an earlier one in the same folder. */
	public hasReplacedResult(): boolean {
		return this.result !== null && !(this.result.mode === "mirror" && this.result.isOldCopyKept);
	}

	/** Get what a list shows of it. */
	public getView(): JobView {
		return { ...this.view };
	}

	/** Get everything the page shows of it, but the number of the last event. */
	public getDetail(): Omit<JobDetail, "seq"> {
		return { job: this.getView(), log: [...this.log], problems: [...this.problems.values()], result: this.result };
	}

	/** Get what to keep of it on the disk. Without the links: their addresses work only until the app closes. */
	public getSaved(): SavedJob {
		const { log, result, fileNames, hasPage } = this;
		return { format: 1, view: { ...this.view, links: null }, log, result, fileNames, hasPage };
	}

	/** Get what there is to show in the job's folder, or null when there is nothing. */
	public getContent(): { mode: JobMode; folder: string; fileNames: string[]; hasPage: boolean } | null {
		if (!this.view.hasResult) return null;
		return { mode: this.view.mode, folder: this.view.folder, fileNames: this.fileNames, hasPage: this.hasPage };
	}

	/**
	 * Say where the job's result can be seen.
	 * @param links The addresses. They come with the next change that is told
	 */
	public setLinks(links: ResultLinks | null): void {
		this.view.links = links;
	}

	/**
	 * Mark the job as running.
	 * @return What it needs to run
	 */
	public start(): { plan: JobPlan } & JobExtras {
		// Defensive: the manager starts a job once, before it can end.
		if (!this.active) throw new Error("This job has ended.");
		this.update({ status: "running", startedAt: getNow() });
		return {
			plan: this.active.plan,
			hideSecrets: this.active.hideSecrets,
			signal: this.active.stopper.signal,
			logger: {
				info: (message) => this.addLog("info", message),
				warn: (message) => this.addLog("warn", message),
				error: (message) => this.addLog("error", message),
				debug: () => {
					/* Too much for the page: a line for each request. */
				},
			},
			onEvent: (event) => this.applyEvent(event),
		};
	}

	/**
	 * Cancel the job. One that runs still writes its result.
	 * @return True when that did something. False when it is ending or has ended already
	 */
	public cancel(): boolean {
		if (this.view.status === "running") {
			this.active?.stopper.abort(new Error(CANCEL_TEXT));
			this.update({ status: "stopping" });
			return true;
		}
		if (this.view.status !== "queued") return false;
		this.active = null;
		this.update({ status: "cancelled", endedAt: getNow() });
		return true;
	}

	/**
	 * Note what the job gave. Tell it with `tell`, once its links are known.
	 * @param end Its result, and how it ended
	 */
	public setEnd({ result, stopReason, stopError, fileNames, hasPage }: JobEnd): void {
		this.result = result;
		this.fileNames = fileNames;
		this.hasPage = hasPage;
		// The whole lists are in the result now.
		this.problems.clear();
		const status = stopReason === null ? "finished" : STOP_STATUSES[stopReason];
		const error = status === "failed" ? this.hideSecrets(stopError ?? UNKNOWN_STOP) : null;
		this.setEndView({ status, error, hasResult: true });
	}

	/**
	 * Note that the job ended with nothing to show.
	 * @param err Why
	 */
	public setFailure(err: unknown): void {
		// Defensive: a job ends once, and without its secrets nothing can be told of the error.
		if (!this.active) return;
		const { signal } = this.active.stopper;
		if (signal.aborted && err === signal.reason) {
			this.setEndView({ status: "cancelled" });
			return;
		}
		const error = this.hideSecrets(getErrorMessage(err));
		this.addLog("error", `ERROR: ${error}`);
		this.setEndView({ status: "failed", error });
	}

	/** Tell the listener what the job looks like now. */
	public tell(): void {
		this.publish({ type: "job", job: this.getView() });
	}

	/** Change the view for a job that ends, and forget its secrets. */
	private setEndView(changes: Partial<JobView>): void {
		Object.assign(this.view, { phase: null, endedAt: getNow() }, changes);
		this.active = null;
	}

	/** Change the view, and tell it. */
	private update(changes: Partial<JobView>): void {
		Object.assign(this.view, changes);
		this.tell();
	}

	/** Take in what the crawl tells. Its progress comes at most four times a second, and takes the last address along. */
	private applyEvent(event: CrawlEvent): void {
		if (!this.active) return;
		switch (event.type) {
			case "phase":
				this.update({ phase: event.phase });
				break;
			case "progress": {
				const { found, finished, broken, blocked, pagesRead } = event;
				this.update({ progress: { found, finished, broken, blocked, pagesRead } });
				break;
			}
			case "result": {
				const { url, status, kind, httpStatus, problem } = event;
				this.view.lastUrl = url;
				this.applyResult({ url, status, kind, httpStatus, problem: this.hideSecrets(problem) });
				break;
			}
		}
	}

	/** Keep an address that is broken or blocked, and drop one that no longer is. */
	private applyResult(result: CrawlResult): void {
		const isProblem = result.status === "broken" || result.status === "blocked";
		const isKnown = this.problems.has(result.url);
		if (isProblem ? !isKnown && this.problems.size >= MAX_LIST_ITEMS : !isKnown) return;
		if (isProblem) this.problems.set(result.url, result);
		else this.problems.delete(result.url);
		this.publish({ type: "problem", jobId: this.view.id, result });
	}

	/** Add a line to the log, and tell it. One that comes after the end is dropped: its secrets can't be hidden any more. */
	private addLog(level: JobLogLine["level"], message: string): void {
		if (!this.active) return;
		const line: JobLogLine = { at: getNow(), level, text: cleanLine(this.hideSecrets(message)) };
		this.log.push(line);
		if (this.log.length > MAX_LOG_LINES) this.log.shift();
		this.publish({ type: "log", jobId: this.view.id, line });
	}

	/** Take the job's own secrets out of a text. */
	private hideSecrets(text: string): string {
		return this.active ? this.active.hideSecrets(text) : text;
	}
}

/**
 * Make a job that waits for its turn.
 * @param plan What it does
 * @param folder The folder it writes in
 * @param publish Gets every change
 * @return The job. Nobody has been told of it yet
 */
export function createJob(plan: JobPlan, folder: string, publish: (data: AppEventData) => void): AppJob {
	const { mode, startUrls, settings, secretSettings } = plan;
	const view: JobView = {
		id: randomBytes(ID_BYTES).toString("hex"),
		mode,
		status: "queued",
		startUrls,
		settings,
		secretSettings,
		folder,
		createdAt: getNow(),
		startedAt: null,
		endedAt: null,
		phase: null,
		progress: { found: 0, finished: 0, broken: 0, blocked: 0, pagesRead: 0 },
		lastUrl: "",
		error: null,
		hasResult: false,
		links: null,
	};
	// Copied one kind at a time, so that the settings stay those of the plan's mode.
	const activePlan: JobPlan =
		plan.mode === "check"
			? { ...plan, options: { ...plan.options, outputDir: folder } }
			: { ...plan, options: { ...plan.options, outputDir: folder } };
	const active = {
		plan: activePlan,
		hideSecrets: createSecretHider(plan.options),
		stopper: new AbortController(),
	};
	return new AppJob({ format: 1, view, log: [], result: null, fileNames: [], hasPage: false }, active, publish);
}

/** Get the time as a reply gives it. */
function getNow(): string {
	return new Date().toISOString();
}

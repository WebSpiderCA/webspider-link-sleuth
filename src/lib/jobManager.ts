import type { JobDetail, JobMode, JobView, ResultLinks } from "../types/app";
import type { Logger } from "../types/logger";
import type { EventHub } from "./eventHub";
import type { JobPlan } from "./jobRequest";
import type { RunJob } from "./jobRunner";
import type { JobStore, SavedJob } from "./jobStore";
import type { OutputPlaces } from "./outputPlaces";

import { AppJob, createJob } from "./appJob";
import { waitWithTimeout } from "./cancel";
import { getErrorMessage } from "./errors";
import { AppError } from "./httpReplies";
import { getFolderKey } from "./outputPlaces";

/** The most jobs that run at once: each has a browser of its own. */
export const MAX_RUNNING_JOBS = 2;
/** The most jobs that wait for their turn. */
export const MAX_QUEUED_JOBS = 10;
/** The most ended jobs in the list. Of older ones, only the files in their folders stay. */
const MAX_ENDED_JOBS = 100;
/** The longest wait for cancelled jobs when the app closes. Writing the report of a very large check takes seconds. */
const STOP_TIMEOUT_MS = 60_000;

/** Where results can be looked at. */
type ContentSites = {
	addSite: (id: string, content: NonNullable<ReturnType<AppJob["getContent"]>>) => ResultLinks | null;
	removeSite: (id: string) => void;
};

/** What the manager works with. */
type ManagerParts = {
	hub: EventHub;
	places: OutputPlaces;
	store: JobStore;
	sites: ContentSites;
	runJob: RunJob;
	logger: Logger;
};

/**
 * JobManager keeps the list of jobs, and runs them: a few at once, the others in the order they came.
 */
export class JobManager {
	private parts: ManagerParts;
	/** By id, in the order they were made. */
	private jobs: Map<string, AppJob>;
	/** The work of jobs that haven't ended. It never rejects. */
	private work: Set<Promise<void>>;
	private isClosing: boolean;

	/**
	 * Create the manager, without jobs.
	 * @param parts What it works with
	 */
	public constructor(parts: ManagerParts) {
		this.parts = parts;
		this.jobs = new Map<string, AppJob>();
		this.work = new Set<Promise<void>>();
		this.isClosing = false;
	}

	/**
	 * Take in the jobs of earlier sessions.
	 * @return A promise that resolves when they are in the list
	 */
	public async load(): Promise<void> {
		const saved = await this.parts.store.load();
		saved.sort((a, b) => compareTimes(a.view, b.view));
		for (const job of saved) this.addSaved(job);
		await this.trim();
	}

	/** Get what the list shows, the newest job first. */
	public getViews(): JobView[] {
		return [...this.jobs.values()].map((job) => job.getView()).reverse();
	}

	/** Count the jobs that closing the app would cancel: those that run, and those that wait. */
	public countActive(): number {
		return [...this.jobs.values()].filter((job) => !job.hasEnded()).length;
	}

	/** Get everything about a job. It throws when there is no such job. */
	public getDetail(id: string): JobDetail {
		return { ...this.getJob(id).getDetail(), seq: this.parts.hub.getSeq() };
	}

	/** Get the full path of a job's folder. It throws when there is no such job. */
	public getFolder(id: string): string {
		return this.getJob(id).getFolder();
	}

	/**
	 * Add a job, and start it when it is its turn.
	 * @param plan What it does
	 * @return What the list shows of it. It throws when there are too many jobs, or it can't have the folder it wants
	 */
	public addJob(plan: JobPlan): JobView {
		if (this.isClosing) throw new AppError("closing", "The app is closing.");
		// With a free place, a job may still have to wait for the browser profile.
		if (this.getJobs("queued").length >= MAX_QUEUED_JOBS) {
			throw new AppError("too-many-jobs", `${MAX_QUEUED_JOBS} jobs are waiting already. Wait until one has started.`);
		}
		const folder = this.parts.places.chooseFolder({
			choice: plan.output,
			mode: plan.mode,
			startUrl: new URL(plan.startUrls[0]),
			isInUse: (path) => this.isInUse(path),
			findJobFolder: (id) => this.findJobFolder(id, plan.mode),
		});
		const { hub, logger } = this.parts;
		const job = createJob(plan, folder, (data) => hub.publish(data));
		this.jobs.set(job.getId(), job);
		job.tell();
		logger.info(`Job ${job.getId()} (${plan.mode}) added.`);
		this.startJobs();
		return job.getView();
	}

	/**
	 * Cancel a job. One that runs writes its result first.
	 * @param id The job
	 * @return What the list shows of it. It throws when there is no such job, or it has ended or is ending
	 */
	public cancelJob(id: string): JobView {
		const job = this.getJob(id);
		if (!job.cancel()) throw new AppError("wrong-status", "This job is stopping already, or has ended.");
		if (job.hasEnded()) this.track(this.keep(job));
		return job.getView();
	}

	/**
	 * Take a job that has ended off the list. The files in its folder stay.
	 * @param id The job. It throws when there is no such job, or it hasn't ended
	 */
	public removeJob(id: string): void {
		const job = this.getJob(id);
		if (!job.hasEnded()) throw new AppError("wrong-status", "This job hasn't ended yet. Cancel it first.");
		this.track(this.forget(job));
	}

	/**
	 * Cancel every job, and wait until each has written what it found and ended its browser.
	 * @return A promise that resolves when that is done. It rejects when it takes too long
	 */
	public async close(): Promise<void> {
		this.isClosing = true;
		for (const job of this.jobs.values()) {
			if (job.cancel() && job.hasEnded()) this.track(this.keep(job));
		}
		const waitForWork = async (): Promise<void> => {
			// Work that ends can add some more, such as keeping the job. All of it ends by itself.
			while (this.work.size > 0) await Promise.all(this.work);
		};
		await waitWithTimeout(waitForWork(), STOP_TIMEOUT_MS, "Some jobs didn't stop in time. Their results may be lost.");
	}

	/** Get a job. It throws when it isn't in the list. */
	private getJob(id: string): AppJob {
		const job = this.jobs.get(id);
		if (!job) throw new AppError("not-found", "This job isn't in the list any more.");
		return job;
	}

	/** Get the jobs with one of these statuses, oldest first. */
	private getJobs(...statuses: JobView["status"][]): AppJob[] {
		return [...this.jobs.values()].filter((job) => statuses.includes(job.getStatus()));
	}

	/** Check whether a job that hasn't ended writes in a folder. */
	private isInUse(folder: string): boolean {
		const key = getFolderKey(folder);
		return [...this.jobs.values()].some((job) => !job.hasEnded() && job.getFolderKey() === key);
	}

	/** Get the folder of an earlier job of a mode, or null when there is no such job. */
	private findJobFolder(id: string, mode: JobMode): string | null {
		const job = this.jobs.get(id);
		return job?.getMode() === mode ? job.getFolder() : null;
	}

	/** Start the jobs whose turn it is. */
	private startJobs(): void {
		for (const job of this.getJobs("queued")) {
			// One that fails at once has made room, and started others already.
			if (job.getStatus() !== "queued") continue;
			const running = this.getJobs("running", "stopping");
			if (this.isClosing || running.length >= MAX_RUNNING_JOBS) return;
			// Chrome opens a profile once. A job that waits for it doesn't hold up those behind it.
			if (job.isKeepingLogins() && running.some((other) => other.isKeepingLogins())) continue;
			this.track(this.processJob(job));
		}
	}

	/**
	 * Run a job, keep what it gave, and start the next one.
	 * @param job The job
	 * @return A promise that resolves when the job has ended. It never rejects: a failure is the job's own
	 */
	private async processJob(job: AppJob): Promise<void> {
		const { runJob, logger } = this.parts;
		try {
			const { plan, ...extras } = job.start();
			job.setEnd(await runJob(plan, extras));
			this.addSite(job);
		} catch (err) {
			job.setFailure(err);
		}
		job.tell();
		logger.info(`Job ${job.getId()} ${job.getStatus()}.`);
		this.startJobs();
		await this.keep(job);
	}

	/** Keep a job that has ended on the disk, in place of the one whose result it replaced, and of the oldest ones. */
	private async keep(job: AppJob): Promise<void> {
		if (job.hasReplacedResult()) {
			const key = job.getFolderKey();
			const isReplaced = (other: AppJob): boolean =>
				other !== job && other.hasEnded() && other.getMode() === job.getMode() && other.getFolderKey() === key;
			for (const other of [...this.jobs.values()].filter(isReplaced)) await this.forget(other);
		}
		await this.parts.store.save(job.getSaved());
		// The user may have removed it meanwhile.
		if (!this.jobs.has(job.getId())) await this.parts.store.remove(job.getId());
		await this.trim();
	}

	/** Forget the oldest ended jobs when there are too many. */
	private async trim(): Promise<void> {
		const ended = [...this.jobs.values()].filter((job) => job.hasEnded());
		for (const job of ended.slice(0, Math.max(0, ended.length - MAX_ENDED_JOBS))) await this.forget(job);
	}

	/** Take a job off the list, here and on the disk. */
	private async forget(job: AppJob): Promise<void> {
		const id = job.getId();
		// Two jobs that end together can both find the same one too old.
		if (!this.jobs.delete(id)) return;
		this.parts.sites.removeSite(id);
		this.parts.hub.publish({ type: "removed", jobId: id });
		await this.parts.store.remove(id);
	}

	/** Take in a job of an earlier session. */
	private addSaved(saved: SavedJob): void {
		const job = new AppJob(saved, null, (data) => this.parts.hub.publish(data));
		this.jobs.set(job.getId(), job);
		this.addSite(job);
	}

	/** Make a job's result reachable, when it has one. A failure leaves the job as it ended, without links. */
	private addSite(job: AppJob): void {
		const content = job.getContent();
		try {
			job.setLinks(content && this.parts.sites.addSite(job.getId(), content));
		} catch (err) {
			this.parts.logger.error(`ERROR: The result of job ${job.getId()} can't be shown: ${getErrorMessage(err)}`);
		}
	}

	/**
	 * Remember work until it is done, so that closing the app waits for it.
	 * @param work The work. It handles its own failures
	 */
	private track(work: Promise<void>): void {
		const tracked: Promise<void> = work
			.catch((err: unknown) => this.parts.logger.error(`ERROR: ${getErrorMessage(err)}`))
			.finally(() => this.work.delete(tracked));
		this.work.add(tracked);
	}
}

/** Sort by when the jobs were made. */
function compareTimes(a: JobView, b: JobView): number {
	return a.createdAt < b.createdAt ? -1 : Number(a.createdAt > b.createdAt);
}

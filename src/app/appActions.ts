import type {
	AppEvent,
	AppInfo,
	JobDetail,
	JobList,
	JobReply,
	JobRequest,
	JobView,
	OutputPlace,
	PickReply,
} from "../types/app";
import type { ApiClient } from "./apiClient";
import type { AppStore, Place } from "./appStore";

import { ApiError } from "./apiClient";
import { makeRepeatRequest, needsSecrets } from "./formValues";

/** What the page's address says about the job that is shown. The API's ids have only these characters. */
const JOB_HASH_PATTERN = /^#job=([\w-]+)$/;
const START_PATH = "/";

/** The parts of the browser that the actions use. Tests replace them. */
type BrowserParts = { location: Pick<Location, "hash">; history: Pick<History, "pushState" | "replaceState"> };

/**
 * AppActions does what the page's buttons ask for, and keeps the store in step with the server.
 */
export class AppActions {
	private client: ApiClient;
	private store: AppStore;
	private browser: BrowserParts;
	/** The latest request for a job's details, while it is on its way. */
	private loading: { id: string } | null;

	/**
	 * Create the actions.
	 * @param client Asks the server
	 * @param store Gets what comes back
	 * @param browser The page's address and history
	 */
	public constructor(client: ApiClient, store: AppStore, browser: BrowserParts) {
		this.client = client;
		this.store = store;
		this.browser = browser;
		this.loading = null;
	}

	/**
	 * Read what the app is and which jobs it has.
	 * @return A promise that resolves to the number of the last event that is in it
	 */
	public async load(): Promise<number> {
		await this.loadInfo();
		const seq = await this.loadJobs();
		// Now, not once events come: when they can't, what the job found so far is there all the same.
		this.loadMissing();
		return seq;
	}

	/** Read what the app is, and which browsers there are, once more. */
	public async loadInfo(): Promise<void> {
		this.store.set({ info: await this.client.read<AppInfo>("/api/info") });
	}

	/** Go to the place that the page's address names. */
	public openAddress(): void {
		const id = JOB_HASH_PATTERN.exec(this.browser.location.hash)?.[1];
		this.setPlace(id === undefined ? { kind: "start", basis: null } : { kind: "job", id });
	}

	/** Show a job. */
	public openJob(id: string): void {
		this.browser.history.pushState(null, "", `${START_PATH}#job=${id}`);
		this.setPlace({ kind: "job", id });
	}

	/**
	 * Show the form.
	 * @param basis The job whose settings it starts with, or null
	 */
	public openStart(basis: JobView | null = null): void {
		this.browser.history.pushState(null, "", START_PATH);
		this.setPlace({ kind: "start", basis });
	}

	/**
	 * Take in an event, and ask for what it doesn't have.
	 * @param event The event
	 */
	public handleEvent(event: AppEvent): void {
		const shownId = this.store.getState().shown?.id;
		const shownJob = shownId === undefined ? null : this.store.findJob(shownId);
		this.store.applyEvent(event);
		if (event.type === "reset") {
			this.store.expectDetail();
			// Its answer may be from before the gap.
			this.loading = null;
			this.loadJobs().catch((err: unknown) => this.showError(err));
		}
		if (event.type === "removed" && event.jobId === shownId) this.leaveRemoved(shownJob);
		if (event.type === "reset" || event.type === "job") this.loadMissing();
	}

	/** Ask for the details of the job that is shown, when they aren't there or have no result yet. */
	public loadMissing(): void {
		const { shown } = this.store.getState();
		if (!shown || this.loading?.id === shown.id) return;
		const hasNewResult = shown.result === null && this.store.findJob(shown.id)?.hasResult === true;
		if (!shown.isLoaded || hasNewResult) void this.loadDetail(shown.id);
	}

	/**
	 * Start a job, and show it.
	 * @param request What to do
	 * @return A promise that resolves when it is started. It rejects with an ApiError when the server refuses it
	 */
	public async startJob(request: JobRequest): Promise<void> {
		const { job } = await this.client.send<JobReply>("/api/jobs", request);
		this.store.addJob(job);
		this.openJob(job.id);
	}

	/**
	 * Do a job once more. When it needs passwords, which nobody kept, the form asks for them.
	 * @param job The earlier job
	 */
	public async repeatJob(job: JobView): Promise<void> {
		if (needsSecrets(job)) this.openStart(job);
		else await this.attempt(() => this.startJob(makeRepeatRequest(job)));
	}

	/** Cancel a job. */
	public async cancelJob(id: string): Promise<void> {
		await this.attempt(() => this.client.send(`/api/jobs/${id}/cancel`));
	}

	/** Take a job off the list, and go to the form when it was shown. */
	public async removeJob(id: string): Promise<void> {
		await this.attempt(async () => {
			await this.client.send(`/api/jobs/${id}/remove`);
			if (this.store.getState().shown?.id === id) this.openStart();
		});
	}

	/** Show a job's folder in the computer's file manager. */
	public async openFolder(id: string): Promise<void> {
		await this.attempt(() => this.client.send(`/api/jobs/${id}/open-folder`));
	}

	/**
	 * Let the user pick a folder in the desktop app's own window.
	 * @return A promise that resolves to the folder, or null when the window was closed. It rejects with an ApiError
	 */
	public async pickPlace(): Promise<OutputPlace | null> {
		return (await this.client.send<PickReply>("/api/places/pick", {}, true)).place;
	}

	/** Go somewhere, and ask for what is shown there. */
	private setPlace(place: Place): void {
		this.store.setPlace(place);
		this.loadMissing();
	}

	/** Read the list of jobs. It resolves to the number of the last event that is in it. */
	private async loadJobs(): Promise<number> {
		const list = await this.client.read<JobList>("/api/jobs");
		this.store.setJobs(list);
		return list.seq;
	}

	/** Read a job's details. */
	private async loadDetail(id: string): Promise<void> {
		// Before the first connection there is no secret to ask with.
		if (this.store.getState().info === null) return;
		const loading = { id };
		this.loading = loading;
		try {
			const detail = await this.client.read<JobDetail>(`/api/jobs/${id}`);
			if (this.loading !== loading) return;
			this.loading = null;
			this.store.setDetail(detail);
			// It may have got its result meanwhile.
			if (!detail.job.hasResult) this.loadMissing();
		} catch (err) {
			if (this.loading !== loading) return;
			this.loading = null;
			this.store.setDetailError(id, getMessage(err));
		}
	}

	/**
	 * Go on from a job that was taken off the list: to the one that took its place, or to the form.
	 * @param job The job that was shown
	 */
	private leaveRemoved(job: JobView | null): void {
		const successor = this.store
			.getState()
			.jobs.find(({ folder, mode }) => folder === job?.folder && mode === job.mode);
		const hash = successor ? `#job=${successor.id}` : "";
		this.browser.history.replaceState(null, "", START_PATH + hash);
		this.setPlace(successor ? { kind: "job", id: successor.id } : { kind: "start", basis: null });
	}

	/** Do what a button asks for, and show what went wrong. */
	private async attempt(action: () => Promise<unknown>): Promise<void> {
		this.store.set({ actionError: "" });
		try {
			await action();
		} catch (err) {
			this.showError(err);
		}
	}

	/** Show what went wrong. */
	private showError(err: unknown): void {
		this.store.set({ actionError: getMessage(err) });
	}
}

/** Get the message of an error for people. */
export function getMessage(err: unknown): string {
	if (err instanceof ApiError) return err.message;
	return `Something went wrong in this page: ${err instanceof Error ? err.message : String(err)}`;
}

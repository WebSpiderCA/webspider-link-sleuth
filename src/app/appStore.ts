import type { AppEvent, AppInfo, JobDetail, JobList, JobLogLine, JobResult, JobView } from "../types/app";
import type { CrawlResult } from "../types/crawl";
import type { Connection } from "./eventFeed";

/** The most lines of a log to keep, as many as the server does, and how many may come on top before some are dropped. */
const MAX_LOG_LINES = 500;
const EXTRA_LOG_LINES = 100;
/** The shortest time between two drawings: more can't be read, and costs the computer that crawls. */
const DRAW_INTERVAL_MS = 100;

/** The job on the page, with what isn't in its view. */
export type ShownJob = {
	id: string;
	/** False until its details have come. */
	isLoaded: boolean;
	/** The newest lines, oldest first. */
	log: JobLogLine[];
	/** How many lines came before those, and how often the log was read anew: its lines are then counted from 0 again. */
	droppedLines: number;
	logVersion: number;
	/** What is broken or blocked so far, by address. */
	problems: Map<string, CrawlResult>;
	result: JobResult | null;
	/** Why its details can't be shown, or "". */
	loadError: string;
};

/** What the page is about. A form can start from an earlier job's settings. */
export type Place = { kind: "start"; basis: JobView | null } | { kind: "job"; id: string };

/** Everything the page shows. Views read it and never change it. */
export type AppState = {
	connection: Connection;
	/** Why the connection is lost, when the server said so. */
	connectionMessage: string;
	info: AppInfo | null;
	/** The newest job first. */
	jobs: JobView[];
	place: Place;
	/** Null when no job is shown. */
	shown: ShownJob | null;
	/** What went wrong with the last button that was pressed, or "". */
	actionError: string;
};

/**
 * AppStore holds everything the page shows, takes in what the server says, and tells when to draw.
 */
export class AppStore {
	private state: AppState;
	/** The last event that changed a job, by its id. Jobs that were removed are here too. */
	private jobSeqs: Map<string, number>;
	/** The last event that is in the details of the job that is shown. */
	private shownSeq: number;
	/** Events of the job that is shown, which came before its details did. */
	private heldEvents: AppEvent[];
	private listeners: ((state: AppState) => void)[];
	private timer: ReturnType<typeof setTimeout> | null;
	private drawnAt: number;

	/** Create the store, with nothing in it. */
	public constructor() {
		this.state = {
			connection: "connecting",
			connectionMessage: "",
			info: null,
			jobs: [],
			place: { kind: "start", basis: null },
			shown: null,
			actionError: "",
		};
		this.jobSeqs = new Map<string, number>();
		this.shownSeq = 0;
		this.heldEvents = [];
		this.listeners = [];
		this.timer = null;
		this.drawnAt = -DRAW_INTERVAL_MS;
	}

	/** Get what the page shows now. */
	public getState(): Readonly<AppState> {
		return this.state;
	}

	/** Get a job, or null when it isn't in the list. */
	public findJob(id: string): JobView | null {
		return this.state.jobs.find((job) => job.id === id) ?? null;
	}

	/**
	 * Call a function soon after something has changed. Many changes together are one call.
	 * @param listener The function
	 */
	public subscribe(listener: (state: AppState) => void): void {
		this.listeners.push(listener);
	}

	/**
	 * Change what doesn't come from the server's lists and events.
	 * @param changes The new values
	 */
	public set(changes: Partial<Pick<AppState, "connection" | "connectionMessage" | "info" | "actionError">>): void {
		Object.assign(this.state, changes);
		this.scheduleDrawing();
	}

	/**
	 * Go to another place, and draw it at once: what is typed until then would go into the form that is left.
	 * @param place Where. The details of a job come with `setDetail`
	 */
	public setPlace(place: Place): void {
		this.state.place = place;
		this.state.actionError = "";
		this.state.shown = place.kind === "job" ? makeShownJob(place.id) : null;
		this.heldEvents = [];
		this.draw();
	}

	/**
	 * Take in the list of jobs. Changes that are newer than the list stay.
	 * @param list The server's reply
	 */
	public setJobs({ jobs, seq }: JobList): void {
		const isNewer = (id: string): boolean => (this.jobSeqs.get(id) ?? -1) > seq;
		const kept = this.state.jobs.filter(({ id }) => isNewer(id));
		this.state.jobs = [...kept, ...jobs.filter(({ id }) => !isNewer(id))].sort(compareJobs);
		this.scheduleDrawing();
	}

	/** Add a job that a command has just started, unless its event was faster. */
	public addJob(job: JobView): void {
		if (this.findJob(job.id)) return;
		this.state.jobs = [job, ...this.state.jobs];
		this.scheduleDrawing();
	}

	/**
	 * Take in the details of the job that is shown. Those of another job are left alone.
	 * @param detail The server's reply
	 */
	public setDetail({ job, log, problems, result, seq }: JobDetail): void {
		const { shown } = this.state;
		if (shown?.id !== job.id) return;
		shown.result = result;
		shown.loadError = "";
		if (!shown.isLoaded) {
			shown.isLoaded = true;
			shown.log = [...log];
			shown.droppedLines = 0;
			shown.logVersion++;
			shown.problems = new Map(problems.map((problem) => [problem.url, problem]));
			this.shownSeq = seq;
			const held = this.heldEvents;
			this.heldEvents = [];
			for (const event of held) this.applyToShown(event);
		}
		this.scheduleDrawing();
	}

	/** Say why the details of a job can't be shown. */
	public setDetailError(id: string, message: string): void {
		if (this.state.shown?.id !== id) return;
		this.state.shown.loadError = message;
		this.scheduleDrawing();
	}

	/** Forget the details of the job that is shown, because events were missed. It stays on the page meanwhile. */
	public expectDetail(): void {
		if (this.state.shown) this.state.shown.isLoaded = false;
	}

	/**
	 * Take in an event.
	 * @param event One line of the stream
	 */
	public applyEvent(event: AppEvent): void {
		if (event.type === "ping" || event.type === "end" || event.type === "reset") return;
		if (event.type === "job") {
			const { job } = event;
			this.jobSeqs.set(job.id, event.seq);
			const isKnown = this.findJob(job.id) !== null;
			this.state.jobs = isKnown
				? this.state.jobs.map((other) => (other.id === job.id ? job : other))
				: [job, ...this.state.jobs];
		} else if (event.type === "removed") {
			this.jobSeqs.set(event.jobId, event.seq);
			this.state.jobs = this.state.jobs.filter(({ id }) => id !== event.jobId);
		} else if (this.state.shown?.id === event.jobId) {
			if (this.state.shown.isLoaded) this.applyToShown(event);
			else this.heldEvents.push(event);
		} else {
			// It is about another job, whose details will have it.
			return;
		}
		this.scheduleDrawing();
	}

	/** Take in an event that is about the details of the job that is shown. */
	private applyToShown(event: AppEvent): void {
		const { shown } = this.state;
		if (!shown || !("seq" in event) || event.seq <= this.shownSeq) return;
		this.shownSeq = event.seq;
		if (event.type === "log") {
			shown.log.push(event.line);
			if (shown.log.length <= MAX_LOG_LINES + EXTRA_LOG_LINES) return;
			shown.droppedLines += shown.log.length - MAX_LOG_LINES;
			shown.log = shown.log.slice(-MAX_LOG_LINES);
		} else if (event.type === "problem") {
			const { result } = event;
			if (result.status === "broken" || result.status === "blocked") shown.problems.set(result.url, result);
			else shown.problems.delete(result.url);
		}
	}

	/** Call the listeners soon, but not too often. */
	private scheduleDrawing(): void {
		if (this.timer !== null) return;
		const waitMs = Math.max(0, this.drawnAt + DRAW_INTERVAL_MS - performance.now());
		this.timer = setTimeout(() => this.draw(), waitMs);
	}

	/** Call the listeners now. */
	private draw(): void {
		if (this.timer !== null) clearTimeout(this.timer);
		this.timer = null;
		this.drawnAt = performance.now();
		for (const listener of this.listeners) listener(this.state);
	}
}

/** Make a job to show, before its details have come. */
function makeShownJob(id: string): ShownJob {
	return {
		id,
		isLoaded: false,
		log: [],
		droppedLines: 0,
		logVersion: 0,
		problems: new Map<string, CrawlResult>(),
		result: null,
		loadError: "",
	};
}

/** Sort the newest job first. */
function compareJobs(a: JobView, b: JobView): number {
	if (a.createdAt === b.createdAt) return 0;
	return a.createdAt < b.createdAt ? 1 : -1;
}

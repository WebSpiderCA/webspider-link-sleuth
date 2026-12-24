import type { JobView } from "../types/app";
import type { AppState } from "./appStore";

import { cleanText, make, makeButton, makePageLink, setAttribute, setBadge, setShown, setText } from "./dom";
import { countThings, formatTime, getJobTitle, getPhaseText, getProgressText, STATUS_TEXTS } from "./jobTexts";
import { KeyedList } from "./keyedList";

/** The jobs in sight before the user asks for all. */
const FIRST_JOBS = 12;

/** The elements of a row that change. */
type RowParts = { link: HTMLAnchorElement; badge: HTMLElement; text: HTMLElement };

/**
 * JobList shows every job, the newest first, and leads to each.
 */
export class JobList {
	private element: HTMLElement;
	private emptyLine: HTMLElement;
	private list: KeyedList<JobView>;
	private rows: WeakMap<HTMLElement, RowParts>;
	private allButton: HTMLButtonElement;
	private isWhole: boolean;
	private state: AppState | null;

	/** Create the list, without jobs. */
	public constructor() {
		this.rows = new WeakMap<HTMLElement, RowParts>();
		this.emptyLine = make(
			"p",
			{ class: "help" },
			"Nothing here yet. What you start is listed here, also after a restart.",
		);
		const list = make("ul", { class: "jobs" });
		this.list = new KeyedList<JobView>(list, {
			getKey: ({ id }) => id,
			makeRow: (job) => this.makeRow(job),
			updateRow: (row, job) => this.updateRow(row, job),
		});
		this.allButton = makeButton("", () => {
			this.isWhole = true;
			if (this.state) this.update(this.state);
		});
		this.isWhole = false;
		this.state = null;
		this.element = make(
			"nav",
			{ id: "jobs", "aria-labelledby": "jobs-title" },
			make("h2", { id: "jobs-title" }, "Your checks and copies"),
			this.emptyLine,
			list,
			this.allButton,
		);
	}

	/** Get the list with its heading. */
	public getElement(): HTMLElement {
		return this.element;
	}

	/** Show what has changed. */
	public update(state: AppState): void {
		this.state = state;
		const { jobs, info } = state;
		const isCut = !this.isWhole && jobs.length > FIRST_JOBS;
		this.list.update(isCut ? jobs.slice(0, FIRST_JOBS) : jobs);
		setShown(this.emptyLine, info !== null && jobs.length === 0);
		setText(this.allButton, `Show all ${jobs.length}`);
		setShown(this.allButton, isCut);
	}

	/** Make a job's row. */
	private makeRow(job: JobView): HTMLElement {
		const link = makePageLink(`#job=${job.id}`, cleanText(getJobTitle(job)));
		const parts: RowParts = { link, badge: make("span", {}), text: make("span", { class: "muted" }) };
		const row = make("li", {}, link, make("p", {}, parts.badge, " ", parts.text));
		this.rows.set(row, parts);
		this.updateRow(row, job);
		return row;
	}

	/** Show how a job is now. */
	private updateRow(row: HTMLElement, job: JobView): void {
		const parts = this.rows.get(row);
		if (!parts) return;
		const { label, tone } = STATUS_TEXTS[job.status];
		setBadge(parts.badge, label, tone);
		setText(parts.text, getRowText(job));
		const place = this.state?.place;
		setAttribute(parts.link, "aria-current", place?.kind === "job" && place.id === job.id ? "page" : null);
	}
}

/** Say in a few words how a job goes, or when it was and what it found. */
function getRowText(job: JobView): string {
	if (job.endedAt === null) {
		return job.status !== "queued" && job.progress.found ? getProgressText(job) : getPhaseText(job);
	}
	const time = formatTime(job.createdAt);
	const { broken } = job.progress;
	return job.mode === "check" && job.hasResult && broken ? `${countThings(broken, "broken link")}, ${time}` : time;
}

import type { JobView } from "../types/app";
import type { CrawlResult } from "../types/crawl";
import type { ShownJob } from "./appStore";

import { cleanText, make, makeLink, setShown, setText } from "./dom";
import { formatCount, getPhaseText, getProgressText } from "./jobTexts";
import { KeyedList } from "./keyedList";
import { describeProblem } from "./problemTexts";

/** The most problems shown while a job runs. The result has them in order, with the pages they are on. */
const MAX_LIVE_PROBLEMS = 100;

/**
 * LiveView shows how a job goes on: what it does, how far it is, and what it has found so far.
 */
export class LiveView {
	private element: HTMLElement;
	private phase: HTMLElement;
	private bar: HTMLProgressElement;
	private progress: HTMLElement;
	private address: HTMLElement;
	private problems: HTMLElement;
	private problemCount: HTMLElement;
	private problemList: KeyedList<CrawlResult>;
	private moreLine: HTMLElement;

	/** Create the view, before anything is known. */
	public constructor() {
		this.phase = make("p", { class: "phase", id: "phase" });
		this.bar = make("progress", { "aria-labelledby": "phase" });
		this.progress = make("p", { class: "progress-text" });
		this.address = make("p", { class: "help path now" });
		this.problemCount = make("span", { class: "count" });
		const list = make("ul", { class: "rows" });
		this.problemList = new KeyedList<CrawlResult>(list, { getKey: getProblemKey, makeRow: makeProblemRow });
		this.moreLine = make("p", { class: "help" });
		this.problems = make(
			"section",
			{ class: "section", hidden: true },
			make("h2", {}, "Found so far ", this.problemCount),
			make("p", { class: "help" }, "The result will also say on which pages these are."),
			list,
			this.moreLine,
		);
		const panel = make("div", { class: "panel live" }, this.phase, this.bar, this.progress, this.address);
		this.element = make("div", {}, panel, this.problems);
	}

	/** Get the progress and the problems. */
	public getElement(): HTMLElement {
		return this.element;
	}

	/**
	 * Show how far the job is.
	 * @param job The job, which hasn't ended
	 * @param shown Its problems
	 * @param runningJobs How many jobs run at once
	 */
	public update(job: JobView, { problems }: ShownJob, runningJobs: number): void {
		const { status, progress, lastUrl } = job;
		const isQueued = status === "queued";
		setText(this.phase, `${getPhaseText(job)}.`);
		setShown(this.bar, !isQueued);
		// Without a value, the bar says that nobody knows yet.
		if (progress.found > 0) {
			this.bar.max = progress.found;
			this.bar.value = progress.finished;
		}
		const reason = job.settings.keepLogins
			? "It starts when an earlier one is done. Those that stay signed in run one at a time."
			: `It starts when an earlier one is done. ${runningJobs} run at a time.`;
		setText(this.progress, isQueued ? reason : getProgressText(job));
		setText(this.address, lastUrl && status === "running" ? `Now at ${cleanText(lastUrl)}` : "");

		const total = Math.max(problems.size, progress.broken + progress.blocked);
		const items = [...problems.values()].slice(0, MAX_LIVE_PROBLEMS);
		this.problemList.update(items);
		setText(this.problemCount, formatCount(total));
		setText(this.moreLine, total > items.length ? `and ${formatCount(total - items.length)} more so far` : "");
		setShown(this.problems, items.length > 0);
	}
}

/** Get what makes a problem another row: its address, and what is wrong with it. */
function getProblemKey({ url, status, problem }: CrawlResult): string {
	return JSON.stringify([url, status, problem]);
}

/** Make a problem's row. */
function makeProblemRow({ url, status, problem }: CrawlResult): HTMLElement {
	const isBlocked = status === "blocked";
	return make(
		"li",
		{},
		make("p", { class: "address" }, makeLink(url)),
		make(
			"p",
			{ class: "problem" },
			make("span", { class: `badge ${isBlocked ? "warn" : "bad"}` }, isBlocked ? "Blocked" : "Broken"),
			` ${cleanText(describeProblem(problem))}`,
		),
	);
}

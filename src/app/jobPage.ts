import type { AppInfo, JobResult, JobView } from "../types/app";
import type { AppActions } from "./appActions";
import type { AppState, ShownJob } from "./appStore";

import { cleanText, focusOn, make, makeButton, makeLink, setBadge, setShown, setText } from "./dom";
import { getCheckVerdict, getJobTitle, getMirrorNotes, getMirrorVerdict, getTimeText, STATUS_TEXTS } from "./jobTexts";
import { LiveView } from "./liveView";
import { LogView } from "./logView";
import { makeMirrorSections } from "./mirrorView";
import { makeCheckSections, makeVerdict } from "./resultView";
import { getChangedSettings, nameSettings } from "./settingTexts";

const CLOCK_INTERVAL_MS = 1000;
/** What to do when a job has nothing to show. */
const FAILURE_ADVICE = [
	"Open the address in your browser. Does the site work there?",
	"Try again. Sometimes a site or a connection fails for a moment.",
	"Look at the log below: its last lines say what happened.",
];

/**
 * JobPage shows one job: what it is, how it goes or went, what can be done with it, and what it found.
 */
export class JobPage {
	private actions: AppActions;
	private id: string;
	private element: HTMLElement;
	/** Everything but the heading, and what is there instead when the job can't be shown. */
	private body: HTMLElement;
	private missing: HTMLElement;
	private heading: HTMLElement;
	private badge: HTMLElement;
	private time: HTMLElement;
	private starts: HTMLElement;
	private error: HTMLElement;
	private buttons: HTMLElement;
	private live: LiveView;
	private result: HTMLElement;
	private settings: HTMLElement;
	private log: LogView;
	private clock: ReturnType<typeof setInterval>;
	private job: JobView | null;
	/** What the buttons and the result were made from. They are made anew only when that changes. */
	private drawnButtons: string;
	private drawnResult: JobResult | string | null;

	/**
	 * Create the page.
	 * @param actions Does what the buttons say
	 * @param id The job
	 */
	public constructor(actions: AppActions, id: string) {
		this.actions = actions;
		this.id = id;
		this.heading = make("h1", {}, "Loading…");
		this.badge = make("span", { class: "badge", hidden: true });
		this.time = make("span", { class: "muted" });
		this.starts = make("p", { class: "path" });
		this.error = make("p", { class: "notice bad", role: "alert", hidden: true });
		this.buttons = make("div", { class: "actions" });
		this.live = new LiveView();
		this.result = make("div", {});
		this.settings = make("div", {});
		this.log = new LogView();
		this.body = make(
			"div",
			{},
			make("p", { class: "status-line" }, this.badge, " ", this.time),
			this.starts,
			this.error,
			this.buttons,
			this.live.getElement(),
			this.result,
			this.settings,
			this.log.getElement(),
		);
		this.missing = make("div", { role: "alert" });
		this.element = make("article", {}, this.heading, this.body, this.missing);
		this.job = null;
		this.drawnButtons = "";
		this.drawnResult = null;
		this.clock = setInterval(() => this.showTime(), CLOCK_INTERVAL_MS);
	}

	/** Get the page. */
	public getElement(): HTMLElement {
		return this.element;
	}

	/** Get the heading, where reading starts. */
	public getHeading(): HTMLElement {
		return this.heading;
	}

	/** Stop the clock, when the page goes elsewhere. */
	public close(): void {
		clearInterval(this.clock);
	}

	/** Show what has changed. */
	public update({ jobs, shown, info, actionError, connection }: AppState): void {
		const job = jobs.find(({ id }) => id === this.id) ?? null;
		if (!shown || !info) return;
		const isLosingFocus = job === null && this.body.contains(document.activeElement);
		setShown(this.body, job !== null);
		if (isLosingFocus) focusOn(this.heading);
		setShown(this.missing, job === null);
		if (!job) {
			if (shown.loadError) this.showMissing(shown.loadError);
			return;
		}
		setShown(this.live.getElement(), job.endedAt === null);
		if (this.job === null) this.showStart(job, info);
		this.job = job;
		const { label, tone } = STATUS_TEXTS[job.status];
		setBadge(this.badge, label, tone);
		setShown(this.badge, true);
		this.showTime();
		const error = actionError || shown.loadError;
		setText(this.error, error);
		setShown(this.error, error !== "");
		this.showButtons(job, connection === "connected");
		if (job.endedAt === null) this.live.update(job, shown, info.limits.runningJobs);
		else this.showResult(job, shown);
		this.log.update(shown);
	}

	/** Show what never changes. */
	private showStart(job: JobView, info: AppInfo): void {
		setText(this.heading, cleanText(getJobTitle(job)));
		const links = job.startUrls.flatMap((url, i) => [i ? ", " : null, makeLink(url)]);
		this.starts.replaceChildren(...links.filter((link) => link !== null));
		const rows = [["Folder", job.folder], ...getChangedSettings(job, info)];
		this.settings.replaceChildren(
			make(
				"details",
				{ class: "section" },
				make("summary", {}, "Settings"),
				make(
					"dl",
					{ class: "settings" },
					...rows.flatMap(([name, value]) => [make("dt", {}, name), make("dd", { class: "path" }, cleanText(value))]),
				),
				rows.length === 1 ? make("p", { class: "help" }, "All others are as they are at first.") : null,
			),
		);
	}

	/** Say that the job isn't there. Should it come back, everything is shown again. */
	private showMissing(message: string): void {
		this.job = null;
		setText(this.heading, "This one can't be shown");
		if (this.missing.firstChild?.textContent === message) return;
		this.missing.replaceChildren(
			make("p", {}, message),
			makeButton("Start a new one", () => this.actions.openStart(), "primary"),
		);
	}

	/** Show when the job was, or how long it has been running. */
	private showTime(): void {
		if (this.job) setText(this.time, getTimeText(this.job, Date.now()));
	}

	/** Show the buttons that make sense now. */
	private showButtons(job: JobView, isConnected: boolean): void {
		const key = JSON.stringify([job.status, job.hasResult, job.links?.main, isConnected]);
		if (key === this.drawnButtons) return;
		this.drawnButtons = key;
		const hadFocus = this.buttons.contains(document.activeElement);
		// Reports and copies come from the app too, so nothing works without it.
		this.buttons.replaceChildren(...(isConnected ? this.makeButtons(job) : []));
		if (hadFocus) focusOn(this.heading);
	}

	/** Make the buttons for a job's status. */
	private makeButtons(job: JobView): HTMLElement[] {
		const { actions } = this;
		const { id, mode, status, hasResult, links } = job;
		if (status === "stopping") return [];
		if (job.endedAt === null) {
			const text = status === "queued" ? "Take it out" : "Stop";
			return [makeButton(text, () => void actions.cancelJob(id), status === "queued" ? "" : "danger")];
		}
		const main = links?.main ? makeLink(links.main, getMainText(job), "button primary") : null;
		const again = hasResult ? (mode === "check" ? "Check again" : "Update this copy") : "Try again";
		return [
			main,
			makeButton(again, () => void actions.repeatJob(job), main ? "" : "primary"),
			makeButton("Change settings", () => actions.openStart(job)),
			hasResult ? makeButton("Open folder", () => void actions.openFolder(id)) : null,
			makeButton("Remove from the list", () => void actions.removeJob(id), "quiet"),
		].filter((button) => button !== null);
	}

	/** Show what the job gave, once. */
	private showResult(job: JobView, shown: ShownJob): void {
		const state = shown.result ?? (shown.isLoaded && !job.hasResult ? "none" : null);
		if (state === null || state === this.drawnResult) return;
		this.drawnResult = state;
		const content = typeof state === "string" ? [makeFailure(job)] : makeResult(state, job);
		this.result.replaceChildren(...content.filter((element) => element !== null));
	}
}

/** Get what the button that opens the result says. */
function getMainText({ mode, status, hasResult }: JobView): string {
	const isWhole = status === "finished" || !hasResult;
	if (mode === "check") return isWhole ? "Open the report" : "Open the partial report";
	return "Open the copy";
}

/** Make a result: the sentence it comes down to, the numbers and the lists. */
function makeResult(result: JobResult, { links }: JobView): (HTMLElement | null)[] {
	if (result.mode === "check") {
		const files = (links?.files ?? []).filter(({ name }) => name !== "report.html");
		return [
			makeVerdict(getCheckVerdict(result), "This result is partial:", result.partialReasons.map(nameSettings)),
			...makeCheckSections(result, links?.main ?? null),
			files.length
				? make(
						"p",
						{ class: "help files" },
						"This result is also saved as files: ",
						...files.flatMap(({ name, url }, i) => [i ? ", " : null, makeLink(url, name)]),
					)
				: null,
		];
	}
	const noPage = links?.main
		? null
		: make("p", { class: "notice warn" }, "The copy has no page to open, because the start page wasn't saved.");
	return [
		makeVerdict(getMirrorVerdict(result), "What to know:", getMirrorNotes(result)),
		noPage,
		...makeMirrorSections(result),
	];
}

/** Make what is shown when there is no result: why, and what to do. */
function makeFailure({ status, error, startedAt }: JobView): HTMLElement {
	if (status === "cancelled") {
		const when = startedAt === null ? "before it started" : "before it had found anything";
		return makeVerdict({ text: `It was stopped ${when}, so there is nothing to show.`, tone: "warn" }, "", []);
	}
	return make(
		"div",
		{ class: "verdict bad" },
		make("p", { class: "verdict-text" }, "It didn't work, and there is nothing to show."),
		make("p", {}, cleanText(nameSettings(error ?? "Nobody knows why."))),
		make("p", {}, "What you can do:"),
		make("ul", {}, ...FAILURE_ADVICE.map((text) => make("li", {}, text))),
	);
}

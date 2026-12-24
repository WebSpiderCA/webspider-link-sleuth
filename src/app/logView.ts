import type { ShownJob } from "./appStore";

import { cleanText, make, setText } from "./dom";
import { countThings } from "./jobTexts";
import { nameSettings } from "./settingTexts";

/** How far from its end the log may be scrolled to still follow new lines, in pixels. */
const END_MARGIN = 24;

/**
 * LogView shows a job's log, closed at first. New lines go at its end, and it follows them only when its reader is there.
 */
export class LogView {
	private element: HTMLDetailsElement;
	private summary: HTMLElement;
	private lines: HTMLElement;
	private shown: ShownJob | null;
	private logVersion: number;
	/** The number of the next line to show. */
	private nextLine: number;

	/** Create the log, without lines. */
	public constructor() {
		this.summary = make("summary", {}, "Log");
		// Not role="log": a screen reader would then read out every line.
		this.lines = make("ol", { class: "log", tabindex: "0", "aria-label": "Log" });
		this.element = make("details", { class: "section" }, this.summary, this.lines);
		this.element.addEventListener("toggle", () => {
			this.draw();
			this.lines.scrollTop = this.lines.scrollHeight;
		});
		this.shown = null;
		this.logVersion = -1;
		this.nextLine = 0;
	}

	/** Get the log with its summary. */
	public getElement(): HTMLElement {
		return this.element;
	}

	/** Show the lines that are new. */
	public update(shown: ShownJob): void {
		this.shown = shown;
		setText(this.summary, `Log (${countThings(shown.droppedLines + shown.log.length, "line")})`);
		this.draw();
	}

	/** Add what isn't there yet, and drop what the store dropped. Nothing is done while it is closed. */
	private draw(): void {
		const { shown, lines } = this;
		if (!shown || !this.element.open) return;
		if (shown.logVersion !== this.logVersion) {
			lines.replaceChildren();
			this.logVersion = shown.logVersion;
			this.nextLine = 0;
		}
		const end = shown.droppedLines + shown.log.length;
		const first = Math.max(this.nextLine, shown.droppedLines);
		if (first >= end) return;
		const isAtEnd = lines.scrollTop + lines.clientHeight >= lines.scrollHeight - END_MARGIN;
		const news = shown.log.slice(first - shown.droppedLines).map(({ at, level, text }) => {
			const time = new Date(at).toLocaleTimeString(undefined, { timeStyle: "medium" });
			return make(
				"li",
				{ class: level },
				make("span", { class: "log-time" }, time),
				` ${cleanText(nameSettings(text))}`,
			);
		});
		const oldCount = lines.children.length + news.length - shown.log.length;
		for (const row of [...lines.children].slice(0, Math.max(0, oldCount))) row.remove();
		lines.append(...news);
		this.nextLine = end;
		if (isAtEnd) lines.scrollTop = lines.scrollHeight;
	}
}

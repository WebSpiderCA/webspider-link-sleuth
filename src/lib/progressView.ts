import type { CrawlCommand } from "../types/commandLine";
import type { CrawlEvent, CrawlPhase, CrawlProgress } from "../types/crawl";
import type { Logger } from "../types/logger";

import { formatDuration, formatQuantity } from "./format";

/** How progress is shown: one line that changes, a new line now and then, or not at all. */
export type ProgressMode = "live" | "plain" | "off";

/** Where it is written, such as `process.stderr`. */
type ProgressStream = Pick<NodeJS.WriteStream, "write"> & Partial<Pick<NodeJS.WriteStream, "isTTY" | "columns">>;

/** Back to the start of the line, and wipe it. */
const CLEAR_LINE = "\r\x1b[K";
/** The width of a terminal that doesn't tell. */
const DEFAULT_COLUMNS = 80;
/** The live line's clock ticks this often, so that a slow page doesn't look like a program that hangs. */
const TICK_MS = 1000;
/** A log of an hour's run then has 360 lines of progress. */
const PLAIN_INTERVAL_MS = 10_000;
const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60_000;

/** What each phase is called. */
const PHASE_TEXTS: Readonly<Record<CrawlCommand, Readonly<Record<CrawlPhase, string>>>> = {
	check: { starting: "Starting the browser", crawling: "Checking", writing: "Writing the report" },
	mirror: { starting: "Starting the browser", crawling: "Saving", writing: "Finishing the copy" },
};

/**
 * Choose how to show progress.
 * @param stream Where it goes
 * @param isQuiet Whether the user wants none
 * @param env The environment. Build servers set `CI`, and a terminal without control codes says that it is "dumb"
 * @return The mode
 */
export function getProgressMode(
	stream: ProgressStream,
	isQuiet: boolean,
	env: Readonly<Record<string, string | undefined>>,
): ProgressMode {
	if (isQuiet) return "off";
	return stream.isTTY && !env.CI && env.TERM !== "dumb" ? "live" : "plain";
}

/**
 * ProgressView shows how far a run is. It writes only its own words and numbers, never a text from a page.
 */
export class ProgressView {
	private stream: ProgressStream;
	private command: CrawlCommand;
	private mode: ProgressMode;
	private startedMs: number;
	private phase: CrawlPhase | null;
	private progress: CrawlProgress | null;
	private phaseStartedMs: number;
	private timer: NodeJS.Timeout | null;

	/**
	 * Create the view. It shows nothing before the first event.
	 * @param stream Where it goes. Not where the result goes, so that a result in a file has no progress in it
	 * @param command What runs
	 * @param mode How to show it
	 */
	public constructor(stream: ProgressStream, command: CrawlCommand, mode: ProgressMode) {
		this.stream = stream;
		this.command = command;
		this.mode = mode;
		this.startedMs = performance.now();
		this.phase = null;
		this.progress = null;
		this.phaseStartedMs = 0;
		this.timer = null;
	}

	/** Show an event of the run. */
	public showEvent(event: CrawlEvent): void {
		if (this.mode === "off" || event.type === "result") return;
		if (event.type === "progress") {
			this.progress = event;
			this.drawLine();
			return;
		}
		this.phase = event.phase;
		this.phaseStartedMs = performance.now();
		this.progress = null;
		this.showLine();
		// The clock shows the line, not the events: while one page is slow, there are none.
		if (this.timer) clearInterval(this.timer);
		this.timer = setInterval(() => this.showLine(), this.mode === "live" ? TICK_MS : PLAIN_INTERVAL_MS).unref();
	}

	/** Remove the live line, and show nothing from now on. */
	public close(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
		this.clearLine();
		this.mode = "off";
	}

	/**
	 * Make a logger that keeps the live line below what it writes. Otherwise the two would be on one line.
	 * @param logger What writes the lines
	 * @return The logger
	 */
	public wrapLogger(logger: Logger): Logger {
		const wrap = (write: (message: string) => void) => (message: string) => {
			this.clearLine();
			write(message);
			this.drawLine();
		};
		return {
			info: wrap(logger.info),
			debug: wrap(logger.debug),
			warn: wrap(logger.warn),
			error: wrap(logger.error),
		};
	}

	/** Show the line in the way of the mode. */
	private showLine(): void {
		if (this.mode === "live") this.drawLine();
		else this.stream.write(`${this.getText()}\n`);
	}

	/** Write the live line anew in the same place. */
	private drawLine(): void {
		if (this.mode !== "live" || !this.phase) return;
		// A line as wide as the terminal would go on in the next one, which can't be wiped.
		const width = (this.stream.columns || DEFAULT_COLUMNS) - 1;
		this.stream.write(CLEAR_LINE + this.getText().slice(0, width));
	}

	/** Wipe the live line. */
	private clearLine(): void {
		if (this.mode === "live" && this.phase) this.stream.write(CLEAR_LINE);
	}

	/** Get what the line says, in ASCII: a file that Windows PowerShell writes garbles anything else. */
	private getText(): string {
		if (!this.phase) return "";
		const text = PHASE_TEXTS[this.command][this.phase];
		const nowMs = performance.now();
		const elapsed = formatElapsed(nowMs - this.startedMs);
		if (!this.progress) return `${text}...${nowMs - this.phaseStartedMs < TICK_MS ? "" : ` ${elapsed}`}`;
		const { found, finished, pagesRead, broken, blocked } = this.progress;
		return (
			`${text}: ${finished} of ${formatQuantity(found, "address", "addresses")}, ` +
			`${formatQuantity(pagesRead, "page")} read, ${broken} broken, ${blocked} blocked, ${elapsed}`
		);
	}
}

/** Format how long a run has taken so far, in whole seconds. */
function formatElapsed(ms: number): string {
	return ms < MS_PER_MINUTE ? `${Math.floor(ms / MS_PER_SECOND)}s` : formatDuration(ms);
}

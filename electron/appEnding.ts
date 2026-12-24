import type { Logger } from "../src/types/logger";

import { getErrorMessage } from "../src/lib/errors";

/** What ends the app. */
type EndingParts = {
	/** Counts the jobs that ending the app would cancel. */
	countActiveJobs: () => number;
	/** Asks the user whether to stop that many jobs. It resolves to true when they want to. */
	askUser: (jobCount: number) => Promise<boolean>;
	/** Stops the jobs and the server. */
	stop: () => Promise<void>;
	/** Tells the user what went wrong. */
	tellUser: (message: string) => Promise<void>;
	/** Ends the program. Nothing is held back any more then. */
	quit: () => void;
	logger: Logger;
};

/** How far it is. While it asks, the app goes on as before. */
type EndingState = "running" | "asking" | "stopping" | "ended";

/**
 * AppEnding ends the app in order: the user is asked when jobs still run, those write what they found, and only then the
 * program ends.
 */
export class AppEnding {
	private parts: EndingParts;
	private state: EndingState;

	/**
	 * Create it.
	 * @param parts What it works with
	 */
	public constructor(parts: EndingParts) {
		this.parts = parts;
		this.state = "running";
	}

	/**
	 * Handle Electron's question whether the window may close, or the program end. It may only once everything has stopped.
	 * @param event The question
	 */
	public handleRequest(event: { preventDefault: () => void }): void {
		if (this.state === "ended") return;
		event.preventDefault();
		// It never rejects.
		void this.request();
	}

	/**
	 * End the app without asking, such as when the terminal it was started from is closed.
	 * @return A promise that resolves when the program is ending. It never rejects
	 */
	public async end(): Promise<void> {
		if (this.state === "stopping" || this.state === "ended") return;
		await this.finish(false);
	}

	/** Check whether the app is about to end. */
	public isEnding(): boolean {
		return this.state === "stopping" || this.state === "ended";
	}

	/** End the app, unless jobs run and the user would rather keep them. */
	private async request(): Promise<void> {
		if (this.state !== "running") return;
		const jobCount = this.parts.countActiveJobs();
		if (jobCount > 0) {
			this.state = "asking";
			const isWanted = await this.askUser(jobCount);
			// The terminal may have ended the app meanwhile.
			if (this.isEnding()) return;
			if (!isWanted) {
				this.state = "running";
				return;
			}
		}
		await this.finish(true);
	}

	/** Ask the user. When that can't be done, the jobs are kept. */
	private async askUser(jobCount: number): Promise<boolean> {
		try {
			return await this.parts.askUser(jobCount);
		} catch (err) {
			this.parts.logger.error(`ERROR: ${getErrorMessage(err)}`);
			return false;
		}
	}

	/**
	 * Stop everything, then end the program.
	 * @param hasUser Whether the user is there to read a message
	 */
	private async finish(hasUser: boolean): Promise<void> {
		const { stop, tellUser, quit, logger } = this.parts;
		this.state = "stopping";
		try {
			await stop();
		} catch (err) {
			const message = getErrorMessage(err);
			logger.error(`ERROR: ${message}`);
			if (hasUser) await tellUser(message).catch(() => undefined);
		}
		this.state = "ended";
		quit();
	}
}

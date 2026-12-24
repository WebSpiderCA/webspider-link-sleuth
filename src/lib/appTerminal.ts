import type { RunningApp } from "./appServer";
import type { Logger } from "../types/logger";

import { START_CODE_MINUTES } from "./appSession";
import { getErrorMessage } from "./errors";

/** Where the user can press Enter. Tests replace it. */
type TerminalInput = Pick<NodeJS.ReadStream, "on" | "off" | "pause">;

/** What the terminal needs besides the app. */
type TerminalTools = {
	/** Gets what the user should know. */
	logger: Logger;
	/** Prints a start address, and nothing else. It isn't a log: the address holds a code. */
	printAddress: (address: string) => void;
	/** Null when the program wasn't started in a terminal. */
	input: TerminalInput | null;
};

/**
 * AppTerminal is what the user sees of the app in the terminal it was started in. It opens the app in their browser, and
 * again when they press Enter.
 */
export class AppTerminal {
	private app: Pick<RunningApp, "createStartAddress" | "openInBrowser">;
	private tools: TerminalTools;
	private isOpening: boolean;
	private handleInput: () => void;

	/**
	 * Create it.
	 * @param app The running app
	 * @param tools What it needs besides
	 */
	public constructor(app: Pick<RunningApp, "createStartAddress" | "openInBrowser">, tools: TerminalTools) {
		this.app = app;
		this.tools = tools;
		this.isOpening = false;
		this.handleInput = () => {
			// It never rejects.
			if (!this.isOpening) void this.openApp();
		};
	}

	/**
	 * Open the app, and say how to go on.
	 * @param isOpened Whether to open it in the browser. Otherwise its address is printed
	 * @return A promise that resolves when that is done. It never rejects
	 */
	public async start(isOpened: boolean): Promise<void> {
		if (isOpened) await this.openApp();
		else this.showAddress();
		const { logger, input } = this.tools;
		if (input) {
			// Each line is one Enter.
			input.on("data", this.handleInput);
			input.on("error", ignoreInputError);
			logger.info("To open the app again, press Enter. A tab that you open yourself isn't connected.");
		}
		logger.info(
			"To end the app, press Ctrl+C. Checks and mirrors that still run then stop, and write what they found.",
		);
	}

	/** Stop listening for Enter, which would keep the program running. */
	public stop(): void {
		const { input } = this.tools;
		input?.off("data", this.handleInput);
		input?.pause();
	}

	/** Open the app in the browser. When that fails, the user gets the address instead. */
	private async openApp(): Promise<void> {
		const { logger } = this.tools;
		this.isOpening = true;
		try {
			logger.info("Opening the app in your browser.");
			await this.app.openInBrowser();
		} catch (err) {
			logger.warn(`WARN: Your browser can't be opened: ${getErrorMessage(err)}`);
			this.showAddress();
		} finally {
			this.isOpening = false;
		}
	}

	/** Print an address that opens the app, and say what it is. */
	private showAddress(): void {
		this.tools.logger.info(
			`This address opens the app, in a browser on this computer. It works once, within ${START_CODE_MINUTES} minutes. Don't share it: ` +
				"whoever opens it first can use the app.",
		);
		this.tools.printAddress(this.app.createStartAddress());
	}
}

/** Go on without the keyboard, such as when the terminal is closed. */
function ignoreInputError(): void {
	// The app itself is ended by a signal.
}

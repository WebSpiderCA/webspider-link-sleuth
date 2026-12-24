import type { Logger } from "../types/logger";

import { toSingleLine } from "./format";
import { redactText } from "./redact";

/** How much a logger shows. */
type LoggerOptions = {
	/** Also show debug lines. */
	verbose: boolean;
	/** Show only errors, whatever `verbose` says. */
	quiet: boolean;
};

/**
 * Create a logger that writes to the console: warnings and errors to stderr, the rest to stdout. Every message becomes
 * one line without secrets, so text from a crawled page can't fake a line or control the terminal.
 * @param options How much to show
 * @return The logger
 */
export function createLogger({ verbose, quiet }: LoggerOptions): Logger {
	return {
		info: (message) => {
			if (!quiet) console.log(cleanLine(message));
		},
		debug: (message) => {
			if (verbose && !quiet) console.log(cleanLine(message));
		},
		warn: (message) => {
			if (!quiet) console.warn(cleanLine(message));
		},
		error: (message) => {
			console.error(cleanLine(message));
		},
	};
}

/** Go on when nobody reads the program's output any more, as with "| head". What it does is still worth finishing. */
export function ignoreLostOutput(): void {
	for (const stream of [process.stdout, process.stderr]) {
		stream.on("error", () => {
			// There is nobody left to tell.
		});
	}
}

/** Make a message one line without secrets. */
export function cleanLine(message: string): string {
	return redactText(toSingleLine(message));
}

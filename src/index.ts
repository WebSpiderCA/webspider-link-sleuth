#!/usr/bin/env node
import type { AppConfig, CommandLine, CrawlConfig, RunConfig, RunSummary } from "./types/commandLine";
import type { CrawlListener } from "./types/crawl";
import type { Logger } from "./types/logger";

import { join } from "node:path";
import { isatty } from "node:tty";

import { APP_NAME, VERSION } from "./lib/appInfo";
import { startAppServer } from "./lib/appServer";
import { AppTerminal } from "./lib/appTerminal";
import { NoBrowserError } from "./lib/browserFinder";
import { CancelledError, CancelSignals } from "./lib/cancelSignals";
import { CheckProcessor } from "./lib/checkProcessor";
import { getRunCfg } from "./lib/commandConfig";
import { renderHelp } from "./lib/commandHelp";
import { parseCmdArgs } from "./lib/commandLine";
import { getErrorDetails } from "./lib/errorDetails";
import { getErrorMessage } from "./lib/errors";
import { EXIT_CODES } from "./lib/exitCodes";
import { cleanLine, createLogger } from "./lib/logger";
import { MirrorProcessor } from "./lib/mirrorProcessor";
import { getProgressMode, ProgressView } from "./lib/progressView";
import { getCheckSummary, getMirrorSummary, renderSummaryJson } from "./lib/runSummary";

/** What follows the program's name on the command line. */
const FIRST_ARG_INDEX = 2;
/** The longest the program stays once its work is done. Only a browser that doesn't close would keep it longer. */
const MAX_LINGER_MS = 5000;
/** What the system calls the program's input. */
const STDIN_FD = 0;
/** The app's page, beside the built program (`scripts/bundles.ts`). */
const PAGE_DIR = join(import.meta.dirname, "app");

/** What a processor needs besides its settings. */
type RunTools = { logger: Logger; signal: AbortSignal; onEvent: CrawlListener };

/** Shows errors of the command line, and those nobody expected. */
const errorLogger = createLogger({ verbose: false, quiet: true });

/**
 * Run the program.
 * @param args What follows the program's name on the command line
 * @return A promise that resolves to the exit code
 */
async function main(args: readonly string[]): Promise<number> {
	let config: RunConfig;
	try {
		const commandLine = parseCmdArgs(args);
		if (commandLine.kind !== "run") {
			console.log(getInfo(commandLine));
			return EXIT_CODES.ok;
		}
		config = getRunCfg(commandLine);
	} catch (err) {
		errorLogger.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
		return err instanceof NoBrowserError ? EXIT_CODES.failed : EXIT_CODES.wrongUsage;
	}
	return config.command === "gui" ? runApp(config) : runCrawl(config);
}

/** Get what `--help` and `--version` print. */
function getInfo(commandLine: Exclude<CommandLine, { kind: "run" }>): string {
	return commandLine.kind === "version" ? VERSION : renderHelp(commandLine.topic);
}

/**
 * Run the app until the user ends it.
 * @param config Its settings
 * @return A promise that resolves to the exit code
 */
async function runApp({ port, isOpened }: AppConfig): Promise<number> {
	// To stderr, as every command's messages: only an address that was asked for goes to stdout.
	const logger: Logger = {
		...createLogger({ verbose: false, quiet: false }),
		info: (text) => console.error(cleanLine(text)),
	};
	// The page shows how the jobs go.
	const serverLogger: Logger = { ...logger, info: logger.debug };
	const signals = new CancelSignals({
		onCancel: () => logger.info("Ending the app. To end it at once, without results, press Ctrl+C again."),
		onStopNow: () => process.exit(EXIT_CODES.cancelled),
	});
	signals.listen();
	try {
		const app = await startAppServer({ logger: serverLogger, pageDir: PAGE_DIR, port });
		logger.info(`${APP_NAME} ${VERSION} is running.`);
		const printAddress = (address: string): void => console.log(address);
		// Only a terminal is touched: on Windows, a pipe that another program reads from too would stop this one.
		const input = isatty(STDIN_FD) ? process.stdin : null;
		const terminal = new AppTerminal(app, { logger, printAddress, input });
		try {
			await terminal.start(isOpened);
			await waitForAbort(signals.getSignal());
		} finally {
			terminal.stop();
			await app.stop();
		}
		return EXIT_CODES.ok;
	} catch (err) {
		errorLogger.error(`ERROR: ${getErrorMessage(err)}`);
		return EXIT_CODES.failed;
	} finally {
		signals.finish();
	}
}

/**
 * Wait until something is cancelled.
 * @param signal Says when
 * @return A promise that resolves then
 */
async function waitForAbort(signal: AbortSignal): Promise<void> {
	if (signal.aborted) return;
	await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
}

/**
 * Check or mirror a site until its result is written.
 * @param config The command and its settings
 * @return A promise that resolves to the exit code
 */
async function runCrawl(config: CrawlConfig): Promise<number> {
	const { isJson, isQuiet, isVerbose } = config.output;
	const hasNoMessages = isQuiet || isJson;
	const mode = getProgressMode(process.stderr, hasNoMessages, process.env);
	const view = new ProgressView(process.stderr, config.command, mode);
	const logger = view.wrapLogger(createLogger({ verbose: isVerbose, quiet: hasNoMessages }));
	const signals = new CancelSignals({
		onCancel: () =>
			logger.warn("Stopping. Anything found so far will be written. To stop at once, press Ctrl+C again."),
		// The browser ends with the program: Playwright sees to that when it exits.
		onStopNow: () => process.exit(EXIT_CODES.cancelled),
	});
	signals.listen();
	try {
		const tools: RunTools = { logger, signal: signals.getSignal(), onEvent: (event) => view.showEvent(event) };
		const summary = await runProcessor(config, tools);
		view.close();
		// An empty line keeps the summary apart from the messages before it.
		if (!hasNoMessages) console.log("");
		console.log(isJson ? renderSummaryJson(summary.json) : summary.lines.join("\n"));
		return summary.exitCode;
	} catch (err) {
		view.close();
		if (err instanceof CancelledError) {
			errorLogger.error("Cancelled before the browser had started, so there is no result.");
			return EXIT_CODES.cancelled;
		}
		errorLogger.error(`ERROR: ${getErrorMessage(err)}`);
		if (isVerbose) for (const line of getErrorDetails(err)) errorLogger.error(line);
		return EXIT_CODES.failed;
	} finally {
		signals.finish();
	}
}

/**
 * Check or mirror a site.
 * @param config The command and its settings
 * @param tools What the run needs besides
 * @return A promise that resolves to how it ended. It rejects when there is no result
 */
async function runProcessor(config: CrawlConfig, { logger, signal, onEvent }: RunTools): Promise<RunSummary> {
	if (config.command === "mirror") {
		const processor = new MirrorProcessor(logger, config.options, { signal, onEvent });
		return getMirrorSummary(await processor.runMirrorAction());
	}
	const processor = new CheckProcessor(logger, config.options, { signal, onEvent });
	return getCheckSummary(await processor.runCheckAction(), config.failOnBroken);
}

/**
 * Report an error that nothing handled, and end the program with the exit code for it.
 * @param err Whatever was thrown
 */
function handleFatalError(err: unknown): void {
	errorLogger.error("ERROR: Something went wrong that shouldn't. Please report it, with these lines:");
	for (const line of getErrorDetails(err)) errorLogger.error(line);
	// Node's own exit code for this is the one for broken links. What still runs can't be trusted.
	process.exit(EXIT_CODES.failed);
}

process.on("uncaughtException", handleFatalError);
for (const stream of [process.stdout, process.stderr]) {
	stream.on("error", () => {
		// Whoever read the output has gone, as with "| head". The report is still worth finishing.
	});
}
main(process.argv.slice(FIRST_ARG_INDEX))
	.then((exitCode) => {
		process.exitCode = exitCode;
		setTimeout(() => process.exit(), MAX_LINGER_MS).unref();
	})
	.catch(handleFatalError);

import { spawn } from "node:child_process";

import { CancelSignals } from "../src/lib/cancelSignals";
import { EXIT_CODES } from "../src/lib/exitCodes";
import { PROJECT_ROOT } from "./bundles";
import { findElectron, installElectron } from "./electronProgram";

/**
 * Get Electron's program, and tell the user when that takes a download.
 * @return A promise that resolves to its path. It rejects when it can't be downloaded
 */
async function getElectron(): Promise<string> {
	const path = findElectron();
	if (path !== null) return path;
	console.error("Downloading Electron, which shows the window: about 160 MB, and only this once.");
	return installElectron();
}

/**
 * Open the app's window, and wait until it is closed.
 * @param electronPath Electron's program
 * @param args What follows the command, for Electron
 * @return A promise that resolves to the exit code
 */
async function runWindow(electronPath: string, args: readonly string[]): Promise<number> {
	const child = spawn(electronPath, [...args, PROJECT_ROOT], {
		// The last one is how the window hears of Ctrl+C: Windows doesn't tell a program that has windows.
		stdio: ["inherit", "inherit", "inherit", "ipc"],
		// Elsewhere it would hear of it twice, from the terminal too.
		detached: process.platform !== "win32",
	});
	const signals = new CancelSignals({
		onCancel: () => {
			console.error("Ending the app. To end it at once, without results, press Ctrl+C again.");
			// It may have ended meanwhile.
			child.send("end", () => undefined);
		},
		onStopNow: () => child.kill("SIGKILL"),
	});
	signals.listen();
	return new Promise((resolve, reject) => {
		child.once("error", reject);
		child.once("exit", (exitCode) => resolve(exitCode ?? EXIT_CODES.failed));
	});
}

/** What follows this script on the command line. */
const FIRST_ARG_INDEX = 2;

try {
	process.exitCode = await runWindow(await getElectron(), process.argv.slice(FIRST_ARG_INDEX));
} catch (err) {
	console.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
	process.exitCode = EXIT_CODES.failed;
}

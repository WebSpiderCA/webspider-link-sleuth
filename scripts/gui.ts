import { EXIT_CODES } from "../src/lib/exitCodes";
import { findElectron, installElectron } from "./electronProgram";
import { runWindow } from "./windowProgram";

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

/** What follows this script on the command line. */
const FIRST_ARG_INDEX = 2;

try {
	process.exitCode = await runWindow(await getElectron(), process.argv.slice(FIRST_ARG_INDEX));
} catch (err) {
	console.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
	process.exitCode = EXIT_CODES.failed;
}

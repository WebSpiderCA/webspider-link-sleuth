import { spawn } from "node:child_process";

import { CancelSignals } from "../src/lib/cancelSignals";
import { EXIT_CODES } from "../src/lib/exitCodes";
import { PROJECT_ROOT } from "./bundles";

/**
 * Open the app's window, and wait until it is closed.
 * @param electronPath Electron's program
 * @param args What follows the command, for Electron
 * @param source What the signals come from. Tests replace it
 * @return A promise that resolves to the exit code. It rejects when the program can't be started
 */
export async function runWindow(
	electronPath: string,
	args: readonly string[],
	source: Pick<NodeJS.Process, "on"> = process,
): Promise<number> {
	const child = spawn(electronPath, [...args, PROJECT_ROOT], {
		// The last one is how the window hears of Ctrl+C: Windows doesn't tell a program that has windows.
		stdio: ["inherit", "inherit", "inherit", "ipc"],
		// Elsewhere it would hear of it twice, from the terminal too.
		detached: process.platform !== "win32",
	});
	// A program that a signal ended has no exit code of its own.
	let codeWithoutOwn: number = EXIT_CODES.failed;
	const signals = new CancelSignals(
		{
			onCancel: () => {
				console.error("Ending the app. To end it at once, without results, press Ctrl+C again.");
				// It may have ended meanwhile.
				child.send("end", () => undefined);
			},
			onStopNow: () => {
				codeWithoutOwn = EXIT_CODES.cancelled;
				child.kill("SIGKILL");
			},
		},
		source,
	);
	signals.listen();
	return new Promise((resolve, reject) => {
		child.once("error", reject);
		child.once("exit", (exitCode) => resolve(exitCode ?? codeWithoutOwn));
	});
}

import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { promisify } from "node:util";

import { expect, vi } from "vitest";

/** `execFile` as a promise. It rejects when the program fails. */
const runFile = promisify(execFile);

/** What starts PowerShell without the user's own settings. The script comes after it. */
export const POWERSHELL_ARGS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"];
/** Lists the command line of every program. */
const LIST_SCRIPT = "Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine }";
/** Room for the command lines of a busy computer. */
const MAX_OUTPUT_BYTES = 50_000_000;
/** Listing them takes about 2 seconds, and up to 30 on a busy computer. Once no answer came at all: then it is asked again. */
const LIST_TIMEOUT_MS = 40_000;
/** Long enough for a second try. */
const END_WAIT = { timeout: 90_000, interval: 50 };
/** The time limit for a test that waits for programs to end, with room for what it does before. */
export const PROGRAM_TEST_MS = 180_000;

/**
 * Find the programs that run with a text in their command line.
 * @param text The text, such as the folder of a browser's profile
 * @return A promise that resolves to their command lines
 */
export async function findProcesses(text: string): Promise<string[]> {
	const lines = process.platform === "win32" ? await listWindowsProcesses() : await listLinuxProcesses();
	return lines.filter((line) => line.includes(text));
}

/**
 * Wait until no program runs any more with a text in its command line.
 * @param text The text
 * @return A promise that resolves then. It rejects with their command lines, or why they can't be listed, after 90
 * seconds
 */
export async function waitForNoProcesses(text: string): Promise<void> {
	await vi.waitFor(async () => expect(await findProcesses(text)).toEqual([]), END_WAIT);
}

/** List the command line of every program on Windows. */
async function listWindowsProcesses(): Promise<string[]> {
	const { stdout } = await runFile("powershell.exe", [...POWERSHELL_ARGS, LIST_SCRIPT], {
		windowsHide: true,
		maxBuffer: MAX_OUTPUT_BYTES,
		timeout: LIST_TIMEOUT_MS,
	});
	return stdout.split(/\r?\n/);
}

/** List the command line of every program on Linux. */
async function listLinuxProcesses(): Promise<string[]> {
	const ids = (await readdir("/proc")).filter((name) => /^\d+$/.test(name));
	return Promise.all(
		ids.map(async (id) => {
			try {
				return (await readFile(`/proc/${id}/cmdline`, "utf8")).replaceAll("\0", " ");
			} catch {
				// It has ended since.
				return "";
			}
		}),
	);
}

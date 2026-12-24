import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

import { PROJECT_ROOT } from "./bundles";

/** `execFile` as a promise. It rejects when the program fails. */
const runFile = promisify(execFile);

/** Electron's package. Its installer writes the path of the program in `dist` to a file. */
const ELECTRON_DIR = join(PROJECT_ROOT, "node_modules/electron");
/** Room for what the installer prints. */
const MAX_OUTPUT_BYTES = 10_000_000;

/**
 * Find Electron's program. `npm ci` installs its package only; the program is downloaded later. Don't import the package to
 * find it: that downloads it without a word.
 * @param electronDir The folder of Electron's package
 * @return The full path, or null when the program isn't there or is another version's
 */
export function findElectron(electronDir = ELECTRON_DIR): string | null {
	const distDir = join(electronDir, "dist");
	try {
		const { version } = JSON.parse(readFileSync(join(electronDir, "package.json"), "utf8")) as { version: string };
		if (readFileSync(join(distDir, "version"), "utf8").trim().replace(/^v/, "") !== version) return null;
		const path = join(distDir, readFileSync(join(electronDir, "path.txt"), "utf8"));
		return existsSync(path) ? path : null;
	} catch {
		// One of the files isn't there, so neither is the program.
		return null;
	}
}

/**
 * Download Electron's program with Electron's own installer, which checks it against the checksums in the package.
 * @param electronDir The folder of Electron's package
 * @return A promise that resolves to the program's full path. It rejects when it can't be downloaded
 */
export async function installElectron(electronDir = ELECTRON_DIR): Promise<string> {
	let reason = "its installer left no program";
	try {
		await runFile(process.execPath, [join(electronDir, "install.js")], { maxBuffer: MAX_OUTPUT_BYTES });
	} catch (err) {
		reason = getFailure(err);
	}
	const path = findElectron(electronDir);
	if (path !== null) return path;
	throw new Error(
		`Electron can't be downloaded: ${reason}. Check your internet connection, then try again. ` +
			'Without it, "node bin/webspider.js gui" opens the app in your browser.',
	);
}

/** Get what the installer says went wrong: the first line of the error it prints. */
function getFailure(err: unknown): string {
	const { stderr } = err as { stderr?: string };
	return stderr?.trim().split("\n", 1)[0].trim().replace(/\.$/, "") || "its installer failed";
}

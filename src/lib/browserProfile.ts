import { closeSync, existsSync, openSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

import { getErrorMessage } from "./errors";

/** Where the browsers keep the user's daily profile: below these folders. */
const WINDOWS_DEFAULT_DIRS = ["Google/Chrome", "Microsoft/Edge", "Chromium"];
const MACOS_DEFAULT_DIRS = ["Google/Chrome", "Microsoft Edge", "Chromium"];
const LINUX_DEFAULT_DIRS = [
	".config/google-chrome",
	".config/microsoft-edge",
	".config/chromium",
	"snap/chromium/common/chromium",
];

/** The file a running browser holds open in its profile on Windows, and the link it makes there on other systems. */
const WINDOWS_LOCK_FILE = "lockfile";
const LOCK_LINK = "SingletonLock";
/** What the link leads to: the computer's name and the browser's process id. */
const LOCK_TARGET_PATTERN = /^(.*)-(\d+)$/;

/**
 * Check that a browser can be started with a profile, without harm to it. The folder may be missing: Chrome makes it.
 * @param dir The profile's folder
 * @param defaultDirs Folders the browsers keep daily profiles in
 */
export function checkProfileDir(dir: string, defaultDirs: readonly string[] = getDefaultDirs()): void {
	const path = getRealPath(dir);
	if (existsSync(path) && !statSync(path).isDirectory()) {
		throw new Error(`The profile "${dir}" is a file. Give a folder.`);
	}
	if (defaultDirs.some((defaultDir) => isInside(getRealPath(defaultDir), path))) {
		throw new Error(
			`The profile "${dir}" is the browser's own, and Chrome doesn't let a tool use it. Give a new folder.`,
		);
	}
	let isOpen: boolean;
	try {
		isOpen = isInUse(path);
	} catch (err) {
		throw new Error(`The profile "${dir}" can't be used: ${getErrorMessage(err)}`, { cause: err });
	}
	if (isOpen) {
		throw new Error(`The profile "${dir}" is open in a browser. Close that browser first.`);
	}
}

/** Get the folders the browsers keep daily profiles in, for this system and user. */
function getDefaultDirs(): string[] {
	if (process.platform === "win32") {
		const root = process.env.LOCALAPPDATA;
		return root ? WINDOWS_DEFAULT_DIRS.map((dir) => join(root, dir, "User Data")) : [];
	}
	if (process.platform === "darwin") {
		return MACOS_DEFAULT_DIRS.map((dir) => join(homedir(), "Library/Application Support", dir));
	}
	return LINUX_DEFAULT_DIRS.map((dir) => join(homedir(), dir));
}

/** Get a folder's absolute path with its links followed. The last parts of it may not exist yet. */
function getRealPath(dir: string): string {
	const path = resolve(dir);
	const parent = dirname(path);
	if (existsSync(path)) return realpathSync.native(path);
	return parent === path ? path : join(getRealPath(parent), basename(path));
}

/**
 * Check whether a folder is another one, or somewhere below it.
 * @param parent The other folder
 * @param dir The folder
 * @return True when it is the same or below
 */
function isInside(parent: string, dir: string): boolean {
	// On Windows, `relative` ignores letter case, and gives an absolute path for another drive.
	const path = relative(parent, dir);
	return path !== ".." && !path.startsWith(`..${sep}`) && resolve(parent, path) !== path;
}

/**
 * Check whether a browser runs with a profile. Starting a second one would open a window in the first and then end.
 * @param dir The profile's folder
 * @return True when one does
 */
function isInUse(dir: string): boolean {
	if (process.platform === "win32") return isFileLocked(join(dir, WINDOWS_LOCK_FILE));
	let target: string;
	try {
		target = readlinkSync(join(dir, LOCK_LINK));
	} catch {
		// No link: no browser runs with it.
		return false;
	}
	const match = LOCK_TARGET_PATTERN.exec(target);
	// A browser that crashed leaves its link behind, and Chrome replaces it. One of another computer may still run.
	return match === null || match[1] !== hostname() || isProcessRunning(Number(match[2]));
}

/** Check whether another program holds a file open for itself. A missing file isn't. It throws when it can't tell. */
function isFileLocked(path: string): boolean {
	if (!existsSync(path)) return false;
	try {
		closeSync(openSync(path, "r+"));
		return false;
	} catch (err) {
		// Windows refuses to open a file that is held. Other errors are about the file, such as one that is read-only.
		if (err instanceof Error && "code" in err && err.code === "EBUSY") return true;
		throw err;
	}
}

/** Check whether a process runs. One of another user counts too. */
function isProcessRunning(pid: number): boolean {
	try {
		// Signal 0 only asks; it stops nothing.
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return err instanceof Error && "code" in err && err.code === "EPERM";
	}
}

import { isAbsolute, relative, resolve, sep } from "node:path";

/** Characters that are safe in a folder name on every system. Everything else becomes "_". */
const UNSAFE_NAME_PATTERN = /[^a-z\d.-]/gi;
/** The longest host name kept in a folder name. A host name can have 253 characters, and a folder name 255. */
const MAX_HOST_LENGTH = 100;
/** The drive a Windows path starts with, as in "C:\" and "\\?\C:\". */
const DRIVE_PATTERN = /^(?:[\\/]{2}\?[\\/])?[a-z]:(?=[\\/])/i;

/**
 * Get the full path of a file that must be inside a folder. Only names are compared: links on the disk aren't followed.
 * @param root The folder
 * @param relPath The path inside it, with "/" between names
 * @return The full path. It throws when the path would be outside the folder
 */
export function resolveInside(root: string, relPath: string): string {
	const fullRoot = resolve(root);
	// Resolved name by name, so that a leading "/" stays inside the folder.
	const fullPath = resolve(fullRoot, ...relPath.split("/"));
	const fromRoot = relative(fullRoot, fullPath);
	// On Windows, a path on another drive can't be relative.
	if (fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
		throw new Error(`The path '${relPath}' leads outside its folder. Use a path inside it.`);
	}
	return fullPath;
}

/**
 * Remove the drive from a path a person typed, to look at the rest. Its ":" then can't be mistaken for another one.
 * @param path The path
 * @return The path from its first "/" or "\\" on, or the whole path when it has no drive
 */
export function removeDrive(path: string): string {
	return path.replace(DRIVE_PATTERN, "");
}

/**
 * Get the name of the folder a run writes to when the user didn't choose one.
 * @param mode What the run does, such as "check"
 * @param startUrl The first start address
 * @param now When the run started
 * @return Such as "check-example.com-20260102-030405", in local time
 */
export function getRunFolderName(mode: string, startUrl: URL, now: Date): string {
	const host = startUrl.hostname.replace(UNSAFE_NAME_PATTERN, "_").slice(0, MAX_HOST_LENGTH);
	const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(padTwo).join("");
	const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(padTwo).join("");
	return `${mode}-${host}-${date}-${time}`;
}

/** Write a number with at least two digits. */
function padTwo(value: number): string {
	return String(value).padStart(2, "0");
}

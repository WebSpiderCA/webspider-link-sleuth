import { randomUUID } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";

import { sleep } from "./cancel";
import { getErrorMessage } from "./errors";
import { formatQuantity } from "./format";
import { isRecord } from "./typeGuards";

/** A file to write. Its content is read once. */
type FileToWrite = { path: string; content: Iterable<string> };

/** Text is collected up to this many characters before it goes to the disk. */
const WRITE_SIZE = 256 * 1024;
/** The waits before a refused rename is tried again. Windows virus scanners hold a new file for a moment. */
const RENAME_RETRY_DELAYS_MS = [50, 200, 800];
/** What Windows answers when another program has the file open. */
const LOCKED_CODES: ReadonlySet<string> = new Set(["EBUSY", "EACCES", "EPERM"]);

/** What to do about an error, by its code. */
const LOCKED_HINT = "It may be open in another program, or you may not be allowed to change it.";
const ERROR_HINTS: Readonly<Record<string, string>> = {
	EBUSY: LOCKED_HINT,
	EACCES: LOCKED_HINT,
	EPERM: LOCKED_HINT,
	ENOSPC: "The disk is full.",
	EISDIR: "There is a folder with that name.",
};

/**
 * Write files so that none is ever left half written. Each is written under another name beside its own; when all are
 * done, they are renamed. One that fails leaves the file that was there as it was, and doesn't stop the others.
 * @param files The files. Their folders must exist
 * @return A promise that resolves when all are written. It rejects after trying every one, and names those that failed
 */
export async function writeFiles(files: readonly FileToWrite[]): Promise<void> {
	const failures: string[] = [];
	const written: { path: string; tempPath: string }[] = [];
	for (const { path, content } of files) {
		const tempPath = getTempPath(path);
		try {
			await writeNewFile(tempPath, content);
			written.push({ path, tempPath });
		} catch (err) {
			failures.push(describeFailure(path, err) + (await removeTempFile(tempPath)));
		}
	}
	for (const { path, tempPath } of written) {
		try {
			await replaceFile(tempPath, path);
		} catch (err) {
			failures.push(describeFailure(path, err) + (await removeTempFile(tempPath)));
		}
	}
	if (failures.length) {
		throw new Error(`Can't write ${failures.length} of ${formatQuantity(files.length, "file")}. ${failures.join(" ")}`);
	}
}

/**
 * Check that a file can be written later, without changing it.
 * @param path The file, which may not exist yet. Its folder must exist
 * @return A promise that resolves when it can be written, and rejects with an error that names it when it can't
 */
export async function checkFileWritable(path: string): Promise<void> {
	try {
		// Opening the file for writing also finds a program that has it open, which a look at its permissions doesn't.
		const file = await open(path, "r+");
		const isFile = (await file.stat().finally(() => file.close())).isFile();
		// Windows lets a folder be opened too.
		if (!isFile) throw Object.assign(new Error("it isn't a file"), { code: "EISDIR" });
	} catch (err) {
		if (getErrorCode(err) !== "ENOENT") throw new Error(describeFailure(path, err), { cause: err });
	}
	const tempPath = getTempPath(path);
	try {
		await (await open(tempPath, "wx")).close();
		await rm(tempPath);
	} catch (err) {
		throw new Error(describeFailure(path, err), { cause: err });
	}
}

/**
 * Write a file that doesn't exist yet, and wait until it is on the disk.
 * @param path The file
 * @param content Its content
 * @return A promise that resolves when it is written
 */
async function writeNewFile(path: string, content: Iterable<string>): Promise<void> {
	const file = await open(path, "wx");
	try {
		for (const text of collectText(content)) await file.writeFile(text);
		await file.sync();
	} finally {
		await file.close();
	}
}

/**
 * Join small pieces of text, so that each write to the disk is worth its time.
 * @param pieces The pieces
 * @return Longer pieces with the same text
 */
function* collectText(pieces: Iterable<string>): Generator<string> {
	let text = "";
	for (const piece of pieces) {
		text += piece;
		if (text.length < WRITE_SIZE) continue;
		yield text;
		text = "";
	}
	if (text) yield text;
}

/**
 * Give a finished file its real name, in place of the file that has it now.
 * @param tempPath The finished file
 * @param path Its real name
 * @return A promise that resolves when it is renamed
 */
export async function replaceFile(tempPath: string, path: string): Promise<void> {
	for (const delayMs of RENAME_RETRY_DELAYS_MS) {
		try {
			return await rename(tempPath, path);
		} catch (err) {
			if (!LOCKED_CODES.has(getErrorCode(err))) throw err;
			await sleep(delayMs);
		}
	}
	return rename(tempPath, path);
}

/**
 * Remove a temporary file after a failure.
 * @param tempPath The file, which may not exist
 * @return What to add to the error: nothing, or that the file is still there
 */
async function removeTempFile(tempPath: string): Promise<string> {
	try {
		await rm(tempPath, { force: true });
		return "";
	} catch {
		// The first error matters more than this one, but the user should know what is left behind.
		return ` The unfinished file ${tempPath} is still there.`;
	}
}

/**
 * Make a name for a file while it is being written. It is in the same folder, since a rename can't move a file to
 * another disk.
 * @param path The file's real name
 * @return A name no other file has
 */
function getTempPath(path: string): string {
	return `${path}.${randomUUID()}.tmp`;
}

/**
 * Say which file failed and why.
 * @param path The file
 * @param err What went wrong
 * @return One sentence or two, for people to read
 */
function describeFailure(path: string, err: unknown): string {
	const hint = getErrorHint(err);
	return `Can't write '${path}': ${getErrorMessage(err)}.${hint ? ` ${hint}` : ""}`;
}

/**
 * Say what to do about a file that can't be written, without naming it.
 * @param err What went wrong
 * @return A sentence, or "" when there is nothing to add to the error
 */
export function getErrorHint(err: unknown): string {
	return ERROR_HINTS[getErrorCode(err)] ?? "";
}

/**
 * Get the code of an error from Node.
 * @param err Whatever was thrown
 * @return Such as "ENOENT", or "" when it has none
 */
export function getErrorCode(err: unknown): string {
	return isRecord(err) && typeof err.code === "string" ? err.code : "";
}

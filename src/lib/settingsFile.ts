import { readFileSync } from "node:fs";

import { decodeText } from "./charset";
import { getErrorCode } from "./safeFile";

/** What a line that is only a note starts with. */
const NOTE_MARK = "#";
/** What to say for the errors a person can make. */
const ERROR_TEXTS: Readonly<Record<string, string>> = {
	ENOENT: "There is no such file",
	EISDIR: "It is a folder",
	EACCES: "You may not read it",
	EPERM: "You may not read it",
};

/** What a header or cookie has, and few files have in their names. The ":" of a drive, as in "C:\\", doesn't count. */
const SETTING_PATTERN = /=|:(?![\\/])/;

/**
 * Read a file with one setting a line, such as headers. Windows PowerShell writes UTF-16, which is read too.
 * @param path The file
 * @return Its lines, without empty ones and notes. It throws when it can't be read or has none, without what is in it
 */
export function readSettingsFile(path: string): string[] {
	let bytes: Buffer;
	try {
		bytes = readFileSync(path);
	} catch (err) {
		const reason = ERROR_TEXTS[getErrorCode(err)] ?? "It can't be read";
		throw new Error(`can't use ${describeFile(path)}. ${reason}.`, { cause: err });
	}
	const { text } = decodeText(bytes, { kind: "other", contentType: "" });
	const lines = text.split(/\r\n?|\n/).map((line) => line.trim());
	const settings = lines.filter((line) => line && !line.startsWith(NOTE_MARK));
	// Going on would crawl the site as somebody who isn't signed in.
	if (settings.length === 0) throw new Error(`can't use ${describeFile(path)}. There is nothing in it.`);
	return settings;
}

/** Name a file in a message, unless its name may be a secret that was given to the wrong option. */
function describeFile(path: string): string {
	return SETTING_PATTERN.test(path) ? "the file with that name" : `the file "${path}"`;
}

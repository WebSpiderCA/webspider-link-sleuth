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
		throw new Error(`can't use the file "${path}". ${reason}.`, { cause: err });
	}
	const { text } = decodeText(bytes, { kind: "other", contentType: "" });
	const lines = text.split(/\r\n?|\n/).map((line) => line.trim());
	const settings = lines.filter((line) => line && !line.startsWith(NOTE_MARK));
	// Going on would crawl the site as somebody who isn't signed in.
	if (settings.length === 0) throw new Error(`can't use the file "${path}". There is nothing in it.`);
	return settings;
}

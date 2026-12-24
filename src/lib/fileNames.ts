import { createHash } from "node:crypto";

import { decodePercent } from "./url";

/**
 * Characters that can't be in a file name on some system, or can't be seen in one. The last three groups are control
 * characters, bytes that weren't UTF-8 with the line and paragraph separators, and characters that are invisible or
 * change the direction of the text, which can make "exe.jpg" of "gpj.exe".
 */
const UNSAFE_PATTERN =
	/[<>:"/\\|?*]|[\x00-\x1f\x7f-\x9f]|[\u2028\u2029\ufffd-\uffff]|\p{Default_Ignorable_Code_Point}/gu;
/**
 * Names that mean a device on Windows, whatever ending follows them.
 * https://learn.microsoft.com/windows/win32/fileio/naming-a-file
 */
const DEVICE_NAME_PATTERN = /^(?:con|prn|aux|nul|(?:com|lpt)[\d\u00b9\u00b2\u00b3]|conin\$|conout\$) *(?:\.|$)/i;
/** Windows also gives a file with a long name a short one, such as "LONGNA~1.HTM". */
const SHORT_NAME_PATTERN = /~(?=\d)/g;
/** Stands for a character that can't be used. */
const PLACEHOLDER = "_";
/** The characters of a code made from an address. */
const CODE_LENGTH = 8;

/**
 * Turn a part of an address into a name for a file or folder that works on Windows, macOS and Linux.
 * @param part The part, percent-encoded as in the address
 * @return The name. It is never empty, "." or "..", and has no separators. Different parts can give the same name
 */
export function cleanName(part: string): string {
	const name = decodePercent(part)
		.normalize("NFC")
		.replace(UNSAFE_PATTERN, PLACEHOLDER)
		.replace(SHORT_NAME_PATTERN, PLACEHOLDER);
	// Windows leaves these off. Not a pattern such as /[. ]+$/: its time grows with the square of a long run of dots.
	let end = name.length;
	while (end > 0 && (name[end - 1] === "." || name[end - 1] === " ")) end--;
	const trimmed = name.slice(0, end) || PLACEHOLDER;
	return DEVICE_NAME_PATTERN.test(trimmed) ? PLACEHOLDER + trimmed : trimmed;
}

/**
 * Make a name fit. A name that is cut gets a code made from all of it, so that long names that start alike stay apart.
 * @param name The name
 * @param maxBytes The most bytes it may have in UTF-8. Linux counts bytes; Windows counts fewer for the same name
 * @return The name, or its start with a code
 */
export function shortenName(name: string, maxBytes: number): string {
	if (Buffer.byteLength(name) <= maxBytes) return name;
	const code = `-${getCode(name)}`;
	let kept = "";
	let bytesLeft = maxBytes - code.length;
	// By whole characters, so that none is cut in half.
	for (const character of name) {
		bytesLeft -= Buffer.byteLength(character);
		if (bytesLeft < 0) break;
		kept += character;
	}
	return kept + code;
}

/**
 * Get a short code for a text, always the same for the same text.
 * @param text The text
 * @return Eight hexadecimal digits
 */
export function getCode(text: string): string {
	return createHash("sha256").update(text).digest("hex").slice(0, CODE_LENGTH);
}

/**
 * Get the text that two paths share when some system would take them for the same: Windows and macOS ignore letter
 * case, and macOS the Unicode form.
 * @param path A name or a path
 * @return The text to compare. It isn't a name to use
 */
export function getNameKey(path: string): string {
	// Upper case, as Windows compares: it also brings together letters that have more than one lower case form.
	return path.normalize("NFC").toUpperCase().normalize("NFC");
}

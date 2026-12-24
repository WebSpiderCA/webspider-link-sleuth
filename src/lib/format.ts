/** Units for sizes, each 1,024 times the one before. */
const SIZE_UNITS = ["B", "KB", "MB", "GB", "TB"];
const BYTES_PER_KB = 1024;
/** A number and an optional unit: "1024", "500k", "1.5 GB". */
const SIZE_PATTERN = /^(\d+(?:\.\d+)?)\s*([kmgt])?b?$/i;

/** Lengths of time, for showing a duration. */
const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;

/** Shown for a size or duration that isn't a usable number. */
const UNKNOWN_AMOUNT = "unknown";

/** Terminal commands, such as the colours in Playwright's messages. */
const TERMINAL_CODE_PATTERN = /\x1b\[[\d;?]*[a-z]/gi;
/** White space, control characters, and characters that change the direction of the text around them. */
const LINE_BREAKING_PATTERN = /[\s\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]+/g;
/** Marks a text that was cut. */
const ELLIPSIS = "…";
/** The first half of a character that takes two places in a string, at the end of a text. */
const SPLIT_CHARACTER_PATTERN = /[\ud800-\udbff]$/;

/**
 * Format a number of bytes for people.
 * @param bytes The size
 * @return Such as "512 B", "1.50 KB" or "120 MB", or "unknown" for a negative number or NaN
 */
export function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return UNKNOWN_AMOUNT;
	let amount = bytes;
	let unitIndex = 0;
	// Compare what will be shown: 1,048,575 bytes is 1.00 MB, not 1024 KB.
	while (Math.round(amount) >= BYTES_PER_KB && unitIndex < SIZE_UNITS.length - 1) {
		amount /= BYTES_PER_KB;
		unitIndex++;
	}
	return `${unitIndex ? formatThreeDigits(amount) : Math.round(amount)} ${SIZE_UNITS[unitIndex]}`;
}

/**
 * Format a length of time for people.
 * @param ms The time in milliseconds
 * @return Such as "250ms", "4.20s", "2m 0s" or "1h 0m 5s". A negative time is "0ms", and NaN is "unknown"
 */
export function formatDuration(ms: number): string {
	if (!Number.isFinite(ms)) return UNKNOWN_AMOUNT;
	const wholeMs = Math.max(0, Math.round(ms));
	if (wholeMs < MS_PER_SECOND) return `${wholeMs}ms`;
	const shownSeconds = formatThreeDigits(wholeMs / MS_PER_SECOND);
	if (Number(shownSeconds) < SECONDS_PER_MINUTE) return `${shownSeconds}s`;

	// Round once, before splitting, so that no part can show 60.
	const totalSeconds = Math.round(wholeMs / MS_PER_SECOND);
	const hours = Math.floor(totalSeconds / SECONDS_PER_HOUR);
	const minutes = Math.floor((totalSeconds % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE);
	const seconds = totalSeconds % SECONDS_PER_MINUTE;
	return hours ? `${hours}h ${minutes}m ${seconds}s` : `${minutes}m ${seconds}s`;
}

/**
 * Format a count with what is counted.
 * @param count How many there are
 * @param singular What one is called, such as "page" or "address"
 * @param plural What several are called, when it isn't the same with an "s"
 * @return Such as "1 page", "0 pages" or "2 addresses"
 */
export function formatQuantity(count: number, singular: string, plural = `${singular}s`): string {
	return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * Read a size a person typed.
 * @param text A number of bytes, or one with k, m, g or t, such as "500k", "100MB" or "1.5 GB"
 * @return The size in whole bytes. It throws when the text is anything else
 */
export function parseSize(text: string): number {
	const match = SIZE_PATTERN.exec(text.trim());
	const unitIndex = match?.[2] ? SIZE_UNITS.indexOf(`${match[2].toUpperCase()}B`) : 0;
	const bytes = match ? Math.round(Number(match[1]) * BYTES_PER_KB ** unitIndex) : NaN;
	if (!Number.isSafeInteger(bytes)) {
		throw new Error(`Invalid size '${text}'. Use a number of bytes, or one with k, m, g or t, such as 500k or 100m.`);
	}
	return bytes;
}

/**
 * Put a text on one line, without anything that could start a new line or control a terminal.
 * @param text The text
 * @return The text with each run of white space and control characters made one space, and none at the ends
 */
export function toSingleLine(text: string): string {
	return text.replace(TERMINAL_CODE_PATTERN, "").replace(LINE_BREAKING_PATTERN, " ").trim();
}

/**
 * Cut a text that is too long to show.
 * @param text The text
 * @param maxLength The longest result, at least 1
 * @return The text, or its start and "…"
 */
export function shortenText(text: string, maxLength: number): string {
	if (text.length <= maxLength) return text;
	return text.slice(0, maxLength - ELLIPSIS.length).replace(SPLIT_CHARACTER_PATTERN, "") + ELLIPSIS;
}

/**
 * Format a number with three digits, or more when its whole part is longer: 1.50, 12.3, 120.
 * @param amount The number, zero or more
 * @return The number as text
 */
function formatThreeDigits(amount: number): string {
	const withTwoDecimals = amount.toFixed(2);
	if (Number(withTwoDecimals) < 10) return withTwoDecimals;
	const withOneDecimal = amount.toFixed(1);
	return Number(withOneDecimal) < 100 ? withOneDecimal : amount.toFixed(0);
}

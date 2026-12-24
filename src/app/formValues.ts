import type {
	AppInfo,
	CheckSettings,
	HeaderSetting,
	JobMode,
	JobRequest,
	JobView,
	MirrorSettings,
	NumberSetting,
	OutputChoice,
	SecretSettingsView,
} from "../types/app";
import type { SettingField } from "./settingFields";

import { formatBytes, parseSize } from "../lib/format";
import { getFields } from "./settingFields";

const MS_PER_SECOND = 1000;
const LINE_PATTERN = /\r?\n/;
/** An address that starts with a scheme, such as "https://" or "mailto:". A port after a name isn't one. */
const SCHEME_PATTERN = /^[a-z][a-z\d+.-]*:(?!\d)/i;
/**
 * Hosts on this computer or the user's own network, whose sites seldom have a certificate: names without a dot or with
 * an ending for such networks, and the private addresses of IPv4 and IPv6.
 */
const LOCAL_HOST_PATTERN =
	/^(?:[^.:]+|.+\.(?:localhost|local|lan|internal|home\.arpa)|(?:10|127)(?:\.\d+){3}|(?:192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01]))(?:\.\d+){2}|\[(?:::1|f[cd]..:.*|fe[89ab].:.*)\])$/;
const WHOLE_NUMBER_PATTERN = /^\d+$/;
/** Whole or with a part, after a point or a comma. */
const DECIMAL_PATTERN = /^(?:\d+(?:[.,]\d+)?|[.,]\d+)$/;

/** What is in the form's fields: a text, or whether a switch is on. By the names of the settings. */
export type FormValues = Record<string, string | boolean>;
/** What is wrong with a field. "startUrls", "moreStartUrls" for all but the first, and "output" are fields too. */
export type FieldProblem = { field: string; message: string };
/** A request that can be sent, or everything that has to be corrected first. */
export type FormResult = { valid: true; request: JobRequest } | { valid: false; problems: FieldProblem[] };

/**
 * Get what the form's fields show for a job's settings.
 * @param mode The kind of job
 * @param settings Its settings, or the defaults
 * @param secrets The names of the secret settings, whose values nobody kept. Without it, there are none
 * @return The fields' values. A header or cookie is there with its name, so that only the value has to be typed
 */
export function getFormValues(
	mode: JobMode,
	settings: CheckSettings | MirrorSettings,
	secrets?: SecretSettingsView,
): FormValues {
	const values: FormValues = {};
	const all = settings as Record<string, unknown>;
	for (const field of getFields(mode)) values[field.name] = field.isSecret ? "" : showValue(field, all[field.name]);
	if (secrets) {
		values.headers = secrets.headerNames.map((name) => `${name}: `).join("\n");
		values.cookies = secrets.cookieNames.map((name) => `${name}=`).join("\n");
	}
	return values;
}

/**
 * Make a request from what is in the form.
 * @param mode The kind of job
 * @param addresses The start addresses, one on each line. The first line has a field of its own
 * @param values The fields' values
 * @param info What the app allows
 * @param output Where the result goes. Undefined is a new folder
 * @return The request, or what is wrong with each field
 */
export function parseForm(
	mode: JobMode,
	addresses: string,
	values: FormValues,
	info: Pick<AppInfo, "limits">,
	output?: OutputChoice,
): FormResult {
	const problems: FieldProblem[] = [];
	const startUrls = parseAddresses(addresses);
	const addressProblem = findAddressProblem(addresses, startUrls, info.limits.startUrls);
	if (addressProblem) problems.push(addressProblem);
	const settings: Record<string, unknown> = {};
	for (const field of getFields(mode)) {
		try {
			const value = parseValue(field, values[field.name] ?? "", info);
			if (value !== undefined) settings[field.name] = value;
		} catch (err) {
			problems.push({ field: field.name, message: err instanceof Error ? err.message : String(err) });
		}
	}
	if (problems.length) return { valid: false, problems };
	return { valid: true, request: { mode, startUrls, settings, ...(output && { output }) } };
}

/**
 * Check whether an earlier job had settings that nobody kept, because they can be secrets.
 * @param job The job
 * @return True when it can't be done again without asking for them
 */
export function needsSecrets({ secretSettings }: JobView): boolean {
	const { hasUserAgent, headerNames, cookieNames, hasLogin } = secretSettings;
	return hasUserAgent || hasLogin || headerNames.length + cookieNames.length > 0;
}

/**
 * Make the request that does a job once more. A copy is brought up to date; a check gets a new report.
 * @param job The earlier job
 * @return The request
 */
export function makeRepeatRequest(job: JobView): JobRequest {
	const { id, mode, startUrls, settings, hasResult } = job;
	const output = mode === "mirror" && hasResult ? { output: { job: id } } : {};
	return { mode, startUrls, settings, ...output };
}

/**
 * Read the start addresses. People leave out "https://", or "http://" for a site on their own network.
 * @param text One address on each line
 * @return The addresses, with a scheme
 */
export function parseAddresses(text: string): string[] {
	return splitLines(text).map((line) => {
		if (SCHEME_PATTERN.test(line)) return line;
		const address = `http://${line}`;
		const isLocal = URL.canParse(address) && LOCAL_HOST_PATTERN.test(new URL(address).hostname);
		return isLocal ? address : `https://${line}`;
	});
}

/** Find what is wrong with the start addresses, as typed and as read, or null. */
function findAddressProblem(text: string, addresses: readonly string[], limit: number): FieldProblem | null {
	if (!text.split("\n", 1)[0].trim()) {
		return { field: "startUrls", message: "Type the address of a website, such as example.com." };
	}
	if (addresses.length > limit) return { field: "moreStartUrls", message: `Give at most ${limit} addresses in all.` };
	const wrongIndex = addresses.findIndex((address) => {
		const url = URL.canParse(address) ? new URL(address) : null;
		return !url || !/^https?:$/.test(url.protocol) || !url.hostname;
	});
	if (wrongIndex < 0) return null;
	// Not the address itself: it can hold a password.
	// The line of the second field: the first field is line 0.
	const which = wrongIndex === 0 ? "This" : `Line ${getLineIndex(text, wrongIndex)}`;
	return {
		field: wrongIndex === 0 ? "startUrls" : "moreStartUrls",
		message: `${which} isn't the address of a website. It looks like example.com or https://example.com/shop/.`,
	};
}

/** Get what a field shows for a setting. */
function showValue({ kind, isInverted }: SettingField, value: unknown): string | boolean {
	if (kind === "switch") return Boolean(value) !== Boolean(isInverted);
	if (value === null || value === undefined) return "";
	if (Array.isArray(value)) return value.join(kind === "extensions" ? ", " : "\n");
	if (kind === "seconds") return String(Number(value) / MS_PER_SECOND);
	return kind === "size" ? showSize(Number(value)) : String(value);
}

/** Write a size so that it can be read back without a loss. */
function showSize(bytes: number): string {
	const text = formatBytes(bytes);
	return parseSize(text) === bytes ? text.replace(/\.0+(?= )/, "") : String(bytes);
}

/**
 * Read a field.
 * @param field The setting
 * @param value What is in the field
 * @param info What the app allows
 * @return The setting's value, or undefined for its default. It throws when the text can't be used
 */
function parseValue(field: SettingField, value: string | boolean, info: Pick<AppInfo, "limits">): unknown {
	if (typeof value === "boolean") return value !== Boolean(field.isInverted);
	const text = value.trim();
	if (!text) return field.emptyValue;
	const { name, kind } = field;
	if (kind === "number" || kind === "seconds")
		return parseNumber(text, kind, info.limits.numbers[name as NumberSetting]);
	if (kind === "size") return parseBytes(text);
	if (kind === "lines") return splitLines(text);
	if (kind === "extensions") return splitExtensions(text);
	if (kind === "headers") return parsePairs(value, ":", "X-Check: let-me-in");
	if (kind === "cookies") return parsePairs(value, "=", "session=abc123");
	return text;
}

/** Read a whole number, or a number of seconds as milliseconds. */
function parseNumber(text: string, kind: "number" | "seconds", { min, max }: { min: number; max: number }): number {
	const isSeconds = kind === "seconds";
	const factor = isSeconds ? MS_PER_SECOND : 1;
	const isNumber = (isSeconds ? DECIMAL_PATTERN : WHOLE_NUMBER_PATTERN).test(text);
	const number = isNumber ? Math.round(Number(text.replace(",", ".")) * factor) : NaN;
	if (number >= min && number <= max) return number;
	const from = (min / factor).toLocaleString("en");
	const to = (max / factor).toLocaleString("en");
	throw new Error(`This must be a ${isSeconds ? "" : "whole "}number from ${from} to ${to}.`);
}

/** Read a size. */
function parseBytes(text: string): number {
	let bytes = 0;
	try {
		bytes = parseSize(text);
	} catch {
		/* The message below says what is wrong, also for 0. */
	}
	if (bytes > 0) return bytes;
	throw new Error("This must be a size, such as 500 KB, 50 MB or 2 GB.");
}

/** Read a list of file types, with or without dots. */
function splitExtensions(text: string): string[] {
	const items = text.split(/[\s,;]+/).filter(Boolean);
	if (items.length) return items.map((item) => item.replace(/^\*?\./, ""));
	throw new Error("Type file endings, such as png, jpg.");
}

/** Read names with values, one on each line. A message never repeats what was typed: it can be a secret. */
function parsePairs(text: string, separator: string, example: string): HeaderSetting[] {
	return splitLines(text).map((line, i) => {
		const index = line.indexOf(separator);
		const name = line.slice(0, Math.max(0, index)).trim();
		const value = line.slice(index + 1).trim();
		if (name && value) return { name, value };
		throw new Error(`Line ${getLineIndex(text, i) + 1} needs a name and a value, such as ${example}.`);
	});
}

/** Get which line of a text, from 0, an item of `splitLines` is on: people count the empty lines too. */
function getLineIndex(text: string, itemIndex: number): number {
	return text.split(LINE_PATTERN).flatMap((line, i) => (line.trim() ? [i] : []))[itemIndex];
}

/** Get the lines of a text that aren't empty. */
function splitLines(text: string): string[] {
	return text
		.split(LINE_PATTERN)
		.map((line) => line.trim())
		.filter(Boolean);
}

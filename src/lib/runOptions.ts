import type { BrowserCookie } from "../types/browser";
import type { CheckOptions, CrawlOptions } from "../types/crawl";
import type { MirrorOptions } from "../types/mirror";
import type { CheckDefaults, MirrorDefaults, NumberOption, RawOptions, RunPlaces } from "../types/options";

import { validateHeaderName, validateHeaderValue } from "node:http";

import { parseCrawlScope } from "./crawlScope";
import { parseSize } from "./format";
import { CHECK_DEFAULTS, MIRROR_DEFAULTS, NUMBER_LIMITS } from "./optionLimits";
import { OptionError, quoteValue } from "./optionError";
import { parseHttpUrl } from "./url";
import { compileUrlFilter } from "./urlFilter";

/** The settings that have no default but can be given. */
const EXTRA_OPTIONS = ["startUrls", "userAgent"];

/** Only digits: "1e3", "0x10" and "5s" aren't what a person means by a number here. */
const WHOLE_NUMBER_PATTERN = /^\d+$/;
/** An extension, with or without its dot. "*.png", "image/png" and "tar.gz" would never match a file. */
const EXTENSION_PATTERN = /^\.?[^\s.*?/\\]+$/;

/**
 * Headers that Chrome sets by itself, by the Fetch standard's list. It leaves the user's own out without a word, while
 * our other requests would send them, so that the same site would answer differently.
 */
const BROWSER_HEADERS: ReadonlySet<string> = new Set(
	[
		"accept-charset accept-encoding access-control-request-headers access-control-request-method connection",
		"content-length cookie2 date dnt expect host keep-alive origin referer set-cookie te trailer transfer-encoding",
		"upgrade via",
	].flatMap((names) => names.split(" ")),
);
const BROWSER_HEADER_PATTERN = /^(?:proxy-|sec-)/;
const COOKIE_HEADER = "cookie";

/** What can't be in a cookie: control characters, and what ends its name or the cookie. */
const COOKIE_NAME_PATTERN = /^[^\x00-\x20\x7f;=]+$/;
const COOKIE_VALUE_PATTERN = /^[^\x00-\x1f\x7f;]*$/;

/**
 * Read the settings of a check: fill in the defaults, and check every type, range and address.
 * @param raw The settings as they were given
 * @param places The folder, the browser and its profile. The caller has chosen these itself
 * @return The settings. It throws an `OptionError` at the first one that is wrong, or that there is no such setting
 */
export function parseCheckOptions(raw: RawOptions, places: RunPlaces): CheckOptions {
	checkOptionNames(raw, CHECK_DEFAULTS);
	return {
		...parseCrawlOptions(raw, places, CHECK_DEFAULTS),
		outputDir: places.outputDir,
		noExternal: parseSwitch(raw, "noExternal", CHECK_DEFAULTS.noExternal),
		checkAnchors: parseSwitch(raw, "checkAnchors", CHECK_DEFAULTS.checkAnchors),
		checkMailto: parseSwitch(raw, "checkMailto", CHECK_DEFAULTS.checkMailto),
	};
}

/**
 * Read the settings of a mirror: fill in the defaults, and check every type, range and address.
 * @param raw The settings as they were given
 * @param places The folder, the browser and its profile. The caller has chosen these itself
 * @return The settings. It throws an `OptionError` at the first one that is wrong, or that there is no such setting
 */
export function parseMirrorOptions(raw: RawOptions, places: RunPlaces): MirrorOptions {
	checkOptionNames(raw, MIRROR_DEFAULTS);
	return {
		...parseCrawlOptions(raw, places, MIRROR_DEFAULTS),
		outputDir: places.outputDir,
		noParent: parseSwitch(raw, "noParent", MIRROR_DEFAULTS.noParent),
		spanHosts: parseSwitch(raw, "spanHosts", MIRROR_DEFAULTS.spanHosts),
		accept: parseExtensions(raw, "accept"),
		reject: parseExtensions(raw, "reject"),
		convertLinks: parseSwitch(raw, "convertLinks", MIRROR_DEFAULTS.convertLinks),
		hostFolders: parseSwitch(raw, "hostFolders", MIRROR_DEFAULTS.hostFolders),
		skipExisting: parseSwitch(raw, "skipExisting", MIRROR_DEFAULTS.skipExisting),
		maxFileBytes: parseByteCount(raw, "maxFileBytes", MIRROR_DEFAULTS.maxFileBytes),
		maxTotalBytes: parseByteCount(raw, "maxTotalBytes", MIRROR_DEFAULTS.maxTotalBytes),
	};
}

/**
 * Read the settings that a check and a mirror share.
 * @param raw The settings as they were given
 * @param places The browser and its profile
 * @param defaults What to use for settings that weren't given
 * @return The settings
 */
function parseCrawlOptions(raw: RawOptions, places: RunPlaces, defaults: CheckDefaults | MirrorDefaults): CrawlOptions {
	const options: CrawlOptions = {
		startUrls: parseStartUrls(raw),
		// Null is a value of its own here: no limit.
		depth: raw.depth === null ? null : parseNumber(raw, "depth", defaults.depth),
		concurrency: parseNumber(raw, "concurrency", defaults.concurrency),
		delayMs: parseNumber(raw, "delayMs", defaults.delayMs),
		timeoutMs: parseNumber(raw, "timeoutMs", defaults.timeoutMs),
		waitMs: parseNumber(raw, "waitMs", defaults.waitMs),
		maxUrls: parseNumber(raw, "maxUrls", defaults.maxUrls),
		include: parsePatterns(raw, "include"),
		exclude: parsePatterns(raw, "exclude"),
		sameDomain: parseSwitch(raw, "sameDomain", defaults.sameDomain),
		ignoreRobots: parseSwitch(raw, "ignoreRobots", defaults.ignoreRobots),
		ignoreHttpsErrors: parseSwitch(raw, "ignoreHttpsErrors", defaults.ignoreHttpsErrors),
		blockMedia: parseSwitch(raw, "blockMedia", defaults.blockMedia),
		hasWindow: parseSwitch(raw, "hasWindow", defaults.hasWindow),
		browser: places.browser,
		lang: parseLang(raw, defaults.lang),
		userAgent: parseUserAgent(raw),
		headers: parseHeaders(raw),
		cookies: parseCookies(raw),
		profileDir: places.profileDir,
	};
	try {
		parseCrawlScope(options);
	} catch (err) {
		// The addresses and patterns are good by now: what is left is about the start addresses together.
		throw new OptionError("startUrls", `can't be used. ${err instanceof Error ? err.message : String(err)}`);
	}
	return options;
}

/**
 * Check that every setting is one we know. A wrong name would otherwise do nothing, without a word.
 * @param raw The settings as they were given. It throws when there is another one among them
 * @param defaults Has the names of the others
 */
function checkOptionNames(raw: RawOptions, defaults: CheckDefaults | MirrorDefaults): void {
	const names = new Set([...EXTRA_OPTIONS, ...Object.keys(defaults)]);
	const unknownName = Object.keys(raw).find((name) => !names.has(name));
	if (unknownName !== undefined) throw new OptionError(quoteValue(unknownName), "isn't a setting here.");
}

/**
 * Get a setting that is one text.
 * @param raw The settings as they were given
 * @param option The setting
 * @return The text without the spaces around it, or undefined when it wasn't given or is empty
 */
function parseText(raw: RawOptions, option: string): string | undefined {
	const value = raw[option];
	if (value === undefined) return undefined;
	if (typeof value !== "string") throw new OptionError(option, "must be a text.");
	return value.trim() || undefined;
}

/**
 * Get a setting that is a list of texts. One text is a list of one.
 * @param raw The settings as they were given
 * @param option The setting
 * @return The texts, none when it wasn't given or is an empty text
 */
function parseTexts(raw: RawOptions, option: string): string[] {
	const value = raw[option];
	if (value === undefined || value === "") return [];
	const items: unknown[] = Array.isArray(value) ? value : [value];
	const texts = items.filter((item): item is string => typeof item === "string");
	if (texts.length !== items.length) throw new OptionError(option, "must be a list of texts.");
	return texts;
}

/**
 * Get a setting that is on or off.
 * @param raw The settings as they were given
 * @param option The setting
 * @param defaultValue What it is when it wasn't given
 * @return True for on
 */
function parseSwitch(raw: RawOptions, option: string, defaultValue: boolean): boolean {
	const value = raw[option];
	if (value === undefined) return defaultValue;
	if (typeof value !== "boolean") throw new OptionError(option, "must be on or off (true or false).");
	return value;
}

/**
 * Get a setting that is a whole number.
 * @param raw The settings as they were given
 * @param option The setting
 * @param defaultValue What it is when it wasn't given
 * @return The number, within its limits
 */
function parseNumber<T extends number | null>(raw: RawOptions, option: NumberOption, defaultValue: T): number | T {
	const value = raw[option];
	if (value === undefined || value === "") return defaultValue;
	const text = typeof value === "number" || typeof value === "string" ? String(value).trim() : "";
	const { min, max, unit } = NUMBER_LIMITS[option];
	const number = Number(text);
	if (WHOLE_NUMBER_PATTERN.test(text) && number >= min && number <= max) return number;
	const kind = unit ? `a whole number of ${unit}` : "a whole number";
	throw new OptionError(option, `must be ${kind} from ${min} to ${max}${text && `, not ${quoteValue(text)}`}.`);
}

/**
 * Get a setting that is a size.
 * @param raw The settings as they were given: a number of bytes, or a text such as "100m"
 * @param option The setting
 * @param defaultValue What it is when it wasn't given
 * @return The size in bytes, at least 1
 */
function parseByteCount(raw: RawOptions, option: string, defaultValue: number): number {
	const value = raw[option];
	if (value === undefined || value === "") return defaultValue;
	const text = typeof value === "number" || typeof value === "string" ? String(value) : "";
	let bytes = 0;
	try {
		bytes = parseSize(text);
	} catch {
		// The message below says what is wrong, also for a size of 0.
	}
	if (bytes > 0) return bytes;
	throw new OptionError(option, `must be a size such as 500k, 100m or 2g${text && `, not ${quoteValue(text)}`}.`);
}

/** Get the start addresses. It throws when there is none, and when one isn't a whole web address. */
function parseStartUrls(raw: RawOptions): string[] {
	const startUrls = parseTexts(raw, "startUrls").map((text) => text.trim());
	if (startUrls.length === 0) {
		throw new OptionError("startUrls", "must have at least one address, such as https://example.com/.");
	}
	const wrong = startUrls.find((text) => !parseHttpUrl(text));
	if (wrong !== undefined) {
		throw new OptionError(
			"startUrls",
			`must be whole web addresses, such as https://example.com/, not ${quoteValue(wrong)}.`,
		);
	}
	return startUrls;
}

/** Get the patterns of `include` or `exclude`. It throws when one can't be used. */
function parsePatterns(raw: RawOptions, option: "include" | "exclude"): string[] {
	const patterns = parseTexts(raw, option);
	try {
		compileUrlFilter(patterns, []);
	} catch (err) {
		throw new OptionError(option, `can't be used. ${err instanceof Error ? err.message : String(err)}`);
	}
	return patterns;
}

/** Get the file extensions of `accept` or `reject`. Each text can hold several, with commas between them. */
function parseExtensions(raw: RawOptions, option: "accept" | "reject"): string[] {
	const texts = parseTexts(raw, option);
	const extensions = texts.flatMap((text) => text.split(",").map((part) => part.trim())).filter(Boolean);
	const wrong = extensions.find((extension) => !EXTENSION_PATTERN.test(extension));
	if (wrong !== undefined) {
		throw new OptionError(option, `must be file extensions, such as png,jpg, not ${quoteValue(wrong)}.`);
	}
	// Only commas: without this, no filter at all would be the result.
	if (texts.length > 0 && extensions.length === 0) {
		throw new OptionError(option, "must have at least one file extension, such as png,jpg.");
	}
	return extensions;
}

/** Get the browser's language. */
function parseLang(raw: RawOptions, defaultValue: string): string {
	const lang = parseText(raw, "lang") ?? defaultValue;
	try {
		return Intl.getCanonicalLocales(lang)[0];
	} catch {
		// Chrome would refuse it too, but on every page.
		throw new OptionError("lang", `must be a language code, such as en-US or fr, not ${quoteValue(lang)}.`);
	}
}

/** Get the user agent, or undefined for the tool's own. */
function parseUserAgent(raw: RawOptions): string | undefined {
	const userAgent = parseText(raw, "userAgent");
	if (userAgent !== undefined && !isHeaderValue(userAgent)) {
		throw new OptionError("userAgent", "has a character that can't be sent.");
	}
	return userAgent;
}

/**
 * Get the headers. A later one replaces an earlier one with the same name.
 * @param raw The settings as they were given: each header as "Name: value"
 * @return The headers, their names in lower case. When one is wrong, the error doesn't repeat it: it may be a secret
 */
function parseHeaders(raw: RawOptions): Record<string, string> {
	const headers = new Map<string, string>();
	for (const text of parseTexts(raw, "headers")) {
		const [name, value] = splitAt(text, ":");
		if (value === null || !isHeaderName(name)) {
			throw new OptionError("headers", 'must look like "Name: value".');
		}
		const key = name.toLowerCase();
		if (key === COOKIE_HEADER) throw new OptionError("headers", "can't hold cookies. Give those as cookies.");
		if (BROWSER_HEADERS.has(key) || BROWSER_HEADER_PATTERN.test(key)) {
			throw new OptionError("headers", `can't set ${quoteValue(name)}, because the browser does that itself.`);
		}
		if (!isHeaderValue(value)) {
			throw new OptionError("headers", `has a value for ${quoteValue(name)} that can't be sent. Check its characters.`);
		}
		headers.set(key, value);
	}
	return Object.fromEntries(headers);
}

/**
 * Get the cookies.
 * @param raw The settings as they were given: each cookie as "name=value"
 * @return The cookies. When one is wrong, the error doesn't repeat it: it may be a secret
 */
function parseCookies(raw: RawOptions): BrowserCookie[] {
	return parseTexts(raw, "cookies").map((text) => {
		const [name, value] = splitAt(text, "=");
		if (value === null || !COOKIE_NAME_PATTERN.test(name) || !COOKIE_VALUE_PATTERN.test(value)) {
			throw new OptionError("cookies", 'must look like "name=value", with each cookie on its own.');
		}
		return { name, value };
	});
}

/**
 * Split a text at the first separator.
 * @param text The text
 * @param separator What is between the two parts
 * @return The parts without the spaces around them. The second is null when there is no separator
 */
function splitAt(text: string, separator: string): [name: string, value: string | null] {
	const index = text.indexOf(separator);
	if (index < 0) return [text.trim(), null];
	return [text.slice(0, index).trim(), text.slice(index + separator.length).trim()];
}

/** Check whether a text can be a header's name. */
function isHeaderName(name: string): boolean {
	try {
		validateHeaderName(name);
		return true;
	} catch {
		return false;
	}
}

/** Check whether a text can be a header's value. */
function isHeaderValue(value: string): boolean {
	try {
		validateHeaderValue("x", value);
		return true;
	} catch {
		return false;
	}
}

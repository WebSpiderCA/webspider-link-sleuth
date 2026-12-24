import type {
	CheckSettings,
	JobMode,
	MirrorSettings,
	OutputChoice,
	SecretSettings,
	SecretSettingsView,
} from "../types/app";
import type { CheckOptions, CrawlOptions } from "../types/crawl";
import type { MirrorOptions } from "../types/mirror";
import type { RawOptions, RunPlaces } from "../types/options";

import { AUTO_BROWSER, chooseBrowser } from "./browserChoice";
import { AppError, checkFields } from "./httpReplies";
import { OptionError } from "./optionError";
import { parseCheckOptions, parseMirrorOptions } from "./runOptions";
import { isRecord } from "./typeGuards";
import { getUrlKey, parseHttpUrl } from "./url";

/** The most start addresses of one job. */
export const MAX_START_URLS = 20;

const REQUEST_FIELDS = ["mode", "startUrls", "output", "settings"];
const SETTINGS_FIELD = "settings";
/** What separates the name from the value in the texts that `runOptions` reads. */
const HEADER_SEPARATOR = ":";
const COOKIE_SEPARATOR = "=";

/** How a message names each setting that can be wrong. A switch can't be, unless the page has a mistake. */
const SETTING_LABELS: Readonly<Record<string, string>> = {
	startUrls: "Start addresses",
	depth: "Depth",
	concurrency: "Pages at once",
	delayMs: "Delay",
	timeoutMs: "Time limit",
	waitMs: "Extra wait",
	maxUrls: "Most addresses",
	include: "Include",
	exclude: "Exclude",
	lang: "Language",
	userAgent: "User agent",
	headers: "Headers",
	cookies: "Cookies",
	accept: "File types to take",
	reject: "File types to leave out",
	maxFileBytes: "Largest file",
	maxTotalBytes: "Most in all",
};

/** What a job does, without where it writes. The options hold its secrets: they never leave the memory. */
export type JobPlan = (
	| { mode: "check"; options: CheckOptions; settings: CheckSettings }
	| { mode: "mirror"; options: MirrorOptions; settings: MirrorSettings }
) & {
	/** Without user names and passwords. */
	startUrls: string[];
	secretSettings: SecretSettingsView;
	/** Where the request wants it to write. */
	output: OutputChoice | undefined;
};

/**
 * Read what a request asks for.
 * @param body The request's JSON
 * @param profileDir The app's own browser profile, for jobs that keep logins
 * @return The plan. Its `outputDir` is still empty. It throws an `AppError` when something is wrong
 */
export function parseJobRequest(body: Record<string, unknown>, profileDir: string): JobPlan {
	checkFields(body, REQUEST_FIELDS);
	const mode = parseMode(body.mode);
	const { settings = {} } = body;
	if (!isRecord(settings)) throw new AppError("bad-request", "The settings must be an object.", SETTINGS_FIELD);
	const { browser = AUTO_BROWSER, keepLogins = false, headers, cookies, ...rest } = settings;
	if ("startUrls" in rest) throw new AppError("bad-request", "Start addresses aren't a setting.", SETTINGS_FIELD);
	if (typeof browser !== "string") throw makeSettingError("browser", "The browser must be an id.");
	if (typeof keepLogins !== "boolean") throw makeSettingError("keepLogins", "Keep logins must be on or off.");

	const raw: RawOptions = {
		...rest,
		startUrls: parseStartUrls(body.startUrls),
		headers: joinPairs(headers, "headers", HEADER_SEPARATOR),
		cookies: joinPairs(cookies, "cookies", COOKIE_SEPARATOR),
	};
	const output = parseOutput(body.output);
	const places: RunPlaces = {
		outputDir: "",
		browser: chooseBrowser(browser),
		profileDir: keepLogins ? profileDir : undefined,
	};
	const appSettings = { browser, keepLogins };
	try {
		if (mode === "check") {
			const options = parseCheckOptions(raw, places);
			return { mode, options, settings: getCheckSettings(options, appSettings), output, ...getPublicParts(options) };
		}
		const options = parseMirrorOptions(raw, places);
		return { mode, options, settings: getMirrorSettings(options, appSettings), output, ...getPublicParts(options) };
	} catch (err) {
		throw err instanceof OptionError ? toAppError(err) : err;
	}
}

/** Get what kind of job a request wants. */
function parseMode(value: unknown): JobMode {
	if (value === "check" || value === "mirror") return value;
	throw new AppError("bad-request", 'The mode must be "check" or "mirror".', "mode");
}

/** Get the start addresses as they came. `runOptions` checks what is in them. */
function parseStartUrls(value: unknown): unknown[] {
	if (!Array.isArray(value)) throw new AppError("bad-request", "The start addresses must be a list.", "startUrls");
	if (value.length <= MAX_START_URLS) return value;
	throw new AppError("bad-setting", `Give at most ${MAX_START_URLS} start addresses.`, "startUrls");
}

/**
 * Get where a request wants the job to write.
 * @param value What came
 * @return The choice, or undefined when the request leaves it to the app. Whether there is such a place isn't checked
 */
function parseOutput(value: unknown): OutputChoice | undefined {
	if (value === undefined) return undefined;
	if (!isRecord(value)) throw new AppError("bad-request", "The output must be an object.", "output");
	const { place, name, job } = value;
	if (typeof job === "string") {
		checkFields(value, ["job"], "output");
		return { job };
	}
	checkFields(value, ["place", "name"], "output");
	if (typeof place !== "string") throw new AppError("bad-request", "The output needs a place.", "output");
	if (name === undefined) return { place };
	if (typeof name !== "string") throw new AppError("bad-request", "A folder's name must be a text.", "output.name");
	return { place, name };
}

/**
 * Write headers or cookies the way `runOptions` reads them.
 * @param value What came: a list of names and values
 * @param option The setting
 * @param separator What goes between the two
 * @return One text for each. When one is wrong, the error doesn't repeat it: it may be a secret
 */
function joinPairs(value: unknown, option: keyof SecretSettings, separator: string): string[] {
	if (value === undefined) return [];
	const items: unknown[] = Array.isArray(value) ? value : [null];
	return items.map((item) => {
		if (isRecord(item)) checkFields(item, ["name", "value"], `${SETTINGS_FIELD}.${option}`);
		// A separator in the name would make a part of it the value.
		if (
			!isRecord(item) ||
			typeof item.name !== "string" ||
			typeof item.value !== "string" ||
			item.name.includes(separator)
		) {
			throw makeSettingError(option, `${SETTING_LABELS[option]} must have a name and a value each.`);
		}
		return `${item.name}${separator}${item.value}`;
	});
}

/** Get what can be shown of a job's addresses and secrets. */
function getPublicParts(options: CrawlOptions): Pick<JobPlan, "startUrls" | "secretSettings"> {
	const urls = options.startUrls.map((address) => parseHttpUrl(address)).filter((url) => url !== null);
	return {
		startUrls: [...new Set(urls.map(getUrlKey))],
		secretSettings: {
			hasUserAgent: options.userAgent !== undefined,
			headerNames: Object.keys(options.headers),
			cookieNames: options.cookies.map(({ name }) => name),
			hasLogin: urls.some((url) => url.username !== "" || url.password !== ""),
		},
	};
}

/** The settings that only the app has. */
type AppOnlySettings = Pick<CheckSettings, "browser" | "keepLogins">;
/** What is shown in another way, or not at all. */
type PrivateName = keyof RunPlaces | "startUrls";

/** Pick the settings to show. One by one, so that a new one that holds a secret isn't among them by accident. */
function getCrawlSettings(
	options: Omit<CrawlOptions, PrivateName>,
	appSettings: AppOnlySettings,
): Omit<CheckSettings, "noExternal" | "checkAnchors" | "checkMailto"> {
	return {
		depth: options.depth,
		concurrency: options.concurrency,
		delayMs: options.delayMs,
		timeoutMs: options.timeoutMs,
		waitMs: options.waitMs,
		maxUrls: options.maxUrls,
		include: [...options.include],
		exclude: [...options.exclude],
		sameDomain: options.sameDomain,
		ignoreRobots: options.ignoreRobots,
		ignoreHttpsErrors: options.ignoreHttpsErrors,
		blockMedia: options.blockMedia,
		hasWindow: options.hasWindow,
		lang: options.lang,
		...appSettings,
	};
}

/**
 * Pick the settings of a check to show.
 * @param options The check's settings, or the defaults
 * @param appSettings The settings that aren't among them
 * @return The settings, without secrets and paths
 */
export function getCheckSettings(
	options: Omit<CheckOptions, PrivateName>,
	appSettings: AppOnlySettings,
): CheckSettings {
	const { noExternal, checkAnchors, checkMailto } = options;
	return { ...getCrawlSettings(options, appSettings), noExternal, checkAnchors, checkMailto };
}

/**
 * Pick the settings of a mirror to show.
 * @param options The mirror's settings, or the defaults
 * @param appSettings The settings that aren't among them
 * @return The settings, without secrets and paths
 */
export function getMirrorSettings(
	options: Omit<MirrorOptions, PrivateName>,
	appSettings: AppOnlySettings,
): MirrorSettings {
	return {
		...getCrawlSettings(options, appSettings),
		noParent: options.noParent,
		spanHosts: options.spanHosts,
		accept: [...options.accept],
		reject: [...options.reject],
		convertLinks: options.convertLinks,
		hostFolders: options.hostFolders,
		skipExisting: options.skipExisting,
		maxFileBytes: options.maxFileBytes,
		maxTotalBytes: options.maxTotalBytes,
	};
}

/** Say that a setting of the request is wrong. */
function makeSettingError(option: string, message: string): AppError {
	return new AppError("bad-setting", message, `${SETTINGS_FIELD}.${option}`);
}

/** Say what `runOptions` found, with a name for the setting that a person knows. */
function toAppError(err: OptionError): AppError {
	const option = err.getOption();
	const label = SETTING_LABELS[option] ?? option;
	const message = `${label} ${err.getProblem()}`;
	if (option === "startUrls") return new AppError("bad-setting", message, option);
	// The name of a setting that doesn't exist is in quotes.
	return /^\w+$/.test(option)
		? makeSettingError(option, message)
		: new AppError("bad-request", message, SETTINGS_FIELD);
}

import type { AppConfig, CommandLine, CrawlCommand, FlagValues, RunConfig } from "../types/commandLine";
import type { RawOptions, RunPlaces } from "../types/options";

import { join, parse, resolve } from "node:path";

import { findBrowsers, getBrowserPath } from "./browserFinder";
import { checkProfileDir } from "./browserProfile";
import { getCommandFlags } from "./commandFlags";
import { OptionError, quoteValue } from "./optionError";
import { getRunFolderName, removeDrive } from "./paths";
import { parseCheckOptions, parseMirrorOptions } from "./runOptions";
import { readSettingsFile } from "./settingsFile";
import { parseHttpUrl } from "./url";

/** Where results go when the user doesn't say: a new folder for each run in this one. */
const DEFAULT_OUTPUT_ROOT = "webspider-out";
const AUTO_BROWSER = "auto";
/** What messages call the start addresses, which have no option of their own. */
const ADDRESSES_LABEL = "Start addresses";

/** The options that name a file, a folder or a program. */
const PATH_FLAGS: ReadonlySet<string> = new Set([
	"output",
	"profile",
	"browser",
	"header-file",
	"cookie-file",
	"url-file",
]);
/** What `--port` can be. 0 is any free one. */
const PORT_PATTERN = /^\d{1,5}$/;
const MAX_PORT = 65_535;
/** The scheme an address starts with. A single letter is a drive. */
const SCHEME_PATTERN = /^[a-z][a-z\d+.-]+:\/\//i;

/** What the settings depend on besides the command line. Tests replace it. */
type RunSurroundings = {
	/** The folder the command was given in. */
	cwd: string;
	now: Date;
	/** Gets the browser's program from what the user chose. */
	getBrowser: (choice: string) => RunPlaces["browser"];
};

/**
 * Get the settings of a run from the command line, and check them all.
 * @param commandLine The command with its options
 * @param surroundings The rest of what they depend on
 * @return The settings. It throws with one sentence when one is wrong, without any value that may be a secret
 */
export function getRunCfg(
	{ command, flags, addresses }: Extract<CommandLine, { kind: "run" }>,
	surroundings: RunSurroundings = { cwd: process.cwd(), now: new Date(), getBrowser },
): RunConfig {
	if (command === "gui") return getAppCfg(flags, addresses);
	checkPathFlags(command, flags);
	const startUrls = [...addresses, ...readFiles(flags, "url-file")];
	if (startUrls.length === 0) {
		throw new Error(`Which site? Give its address, as in "webspider ${command} https://example.com/".`);
	}
	const raw = { ...getRawOptions(command, flags), startUrls };
	const parseOptions = <T>(parse: (raw: RawOptions, places: RunPlaces) => T, places: RunPlaces): T => {
		try {
			return parse(raw, places);
		} catch (err) {
			throw err instanceof OptionError ? new Error(`${getLabel(command, flags, err)} ${err.getProblem()}`) : err;
		}
	};
	// First without the places: a wrong option shouldn't wait for a browser to be found.
	const noPlaces: RunPlaces = { outputDir: "", browser: { name: "", path: "" } };
	parseOptions<unknown>(command === "check" ? parseCheckOptions : parseMirrorOptions, noPlaces);

	const places = getPlaces(command, flags, startUrls[0], surroundings);
	const output = { isJson: flags.has("json"), isQuiet: flags.has("quiet"), isVerbose: flags.has("verbose") };
	return command === "check"
		? { output, command, options: parseOptions(parseCheckOptions, places), failOnBroken: flags.has("fail-on-broken") }
		: { output, command, options: parseOptions(parseMirrorOptions, places) };
}

/**
 * Get the settings of the app.
 * @param flags The options
 * @param addresses What was typed besides them
 * @return The settings. It throws with one sentence when one is wrong
 */
function getAppCfg(flags: FlagValues, addresses: readonly string[]): AppConfig {
	// Not repeated: an address can hold a login.
	if (addresses.length) throw new Error('"webspider gui" takes no address: start checks and mirrors in the app.');
	const port = flags.get("port")?.[0].trim() ?? "0";
	if (!PORT_PATTERN.test(port) || Number(port) > MAX_PORT) {
		throw new Error(`--port must be a whole number from 0 to ${MAX_PORT}, not ${quoteValue(port)}. 0 is any free one.`);
	}
	return { command: "gui", port: Number(port), isOpened: !flags.has("no-open") };
}

/**
 * Check that no option that needs a path got an address. Messages about files, and the names of the folders we make,
 * would repeat the login in it.
 * @param command The command
 * @param flags The options. It throws at the first one that has an address
 */
function checkPathFlags(command: CrawlCommand, flags: FlagValues): void {
	for (const { name, value } of getCommandFlags(command)) {
		if (!PATH_FLAGS.has(name) || !flags.get(name)?.some(isAddressLike)) continue;
		throw new Error(`--${name} needs a value: ${value}. What it got looks like an address.`);
	}
}

/**
 * Check whether a path may be an address, or have a login in it: a ":" and later an "@", whatever else there is. A
 * password can hold any character, "/" and line breaks too, so "a:b/c@d" can't be told from a login and counts as one.
 * @param path What was given as a path
 * @return True when it may. A drive's ":" doesn't count
 */
function isAddressLike(path: string): boolean {
	const text = removeDrive(path.trim());
	const colonIndex = text.indexOf(":");
	return SCHEME_PATTERN.test(text) || (colonIndex >= 0 && text.includes("@", colonIndex));
}

/** Get the values of the options that are settings of a check or a mirror, by the setting's name. */
function getRawOptions(command: CrawlCommand, flags: FlagValues): RawOptions {
	const raw: Record<string, unknown> = {
		headers: readFiles(flags, "header-file"),
		cookies: readFiles(flags, "cookie-file"),
	};
	for (const { name, option, isList, setsTo } of getCommandFlags(command)) {
		const values = flags.get(name);
		if (option === undefined || !values) continue;
		// The command line comes after the files, so its headers and cookies replace theirs.
		if (isList) raw[option] = [...((raw[option] as string[] | undefined) ?? []), ...values];
		else raw[option] = setsTo ?? values[0];
	}
	return raw;
}

/**
 * Read the files an option names.
 * @param flags The options
 * @param name The option
 * @return The lines of all of them. It throws when one can't be used
 */
function readFiles(flags: FlagValues, name: string): string[] {
	return (flags.get(name) ?? []).flatMap((path) => {
		try {
			return readSettingsFile(path);
		} catch (err) {
			throw new Error(`--${name} ${err instanceof Error ? err.message : String(err)}`, { cause: err });
		}
	});
}

/**
 * Get what the user knows a wrong setting by.
 * @param command The command
 * @param flags The options that were given
 * @param error What is wrong
 * @return The option that gave it, or both when it can come from the command line and from a file
 */
function getLabel(command: CrawlCommand, flags: FlagValues, error: OptionError): string {
	const flag = getCommandFlags(command).find(({ option }) => option === error.getOption());
	if (!flag) return flags.has("url-file") ? `${ADDRESSES_LABEL} (also those in --url-file)` : ADDRESSES_LABEL;
	const names = [flag.name, `${flag.name}-file`].filter((name) => flags.has(name));
	return names.map((name) => `--${name}`).join(" or ");
}

/**
 * Get the folder for the result, the browser and its profile.
 * @param command The command
 * @param flags The options
 * @param startUrl The first start address, checked already
 * @param surroundings Where and when the command was given, and the browsers there are
 * @return The places. It throws when the browser or its profile can't be used
 */
function getPlaces(
	command: CrawlCommand,
	flags: FlagValues,
	startUrl: string,
	{ cwd, now, getBrowser: getChosenBrowser }: RunSurroundings,
): RunPlaces {
	const output = flags.get("output")?.[0];
	const url = parseHttpUrl(startUrl);
	// Defensive: the start addresses were checked already.
	if (!url) throw new Error(`${ADDRESSES_LABEL} must be whole web addresses.`);
	const profile = flags.get("profile")?.[0];
	const profileDir = profile === undefined ? undefined : resolve(cwd, profile);
	if (profileDir !== undefined) checkProfileDir(profileDir);
	return {
		outputDir: resolve(cwd, output ?? join(DEFAULT_OUTPUT_ROOT, getRunFolderName(command, url, now))),
		browser: getChosenBrowser(flags.get("browser")?.[0] ?? AUTO_BROWSER),
		profileDir,
	};
}

/**
 * Get the browser to use.
 * @param choice What the user chose: a name, a program's path, or "auto"
 * @return Its program, and a name that doesn't tell where it is
 */
function getBrowser(choice: string): RunPlaces["browser"] {
	const path = getBrowserPath(choice);
	return { name: findBrowsers().find((browser) => browser.path === path)?.name ?? parse(path).name, path };
}

import type { CommandLine, CommandName, FlagValues, RunConfig } from "../types/commandLine";
import type { RawOptions, RunPlaces } from "../types/options";

import { join, parse, resolve } from "node:path";

import { findBrowsers, getBrowserPath } from "./browserFinder";
import { checkProfileDir } from "./browserProfile";
import { getCommandFlags } from "./commandFlags";
import { OptionError } from "./optionError";
import { getRunFolderName } from "./paths";
import { parseCheckOptions, parseMirrorOptions } from "./runOptions";
import { readSettingsFile } from "./settingsFile";
import { parseHttpUrl } from "./url";

/** Where results go when the user doesn't say: a new folder for each run in this one. */
const DEFAULT_OUTPUT_ROOT = "webspider-out";
const AUTO_BROWSER = "auto";
/** What messages call the start addresses, which have no option of their own. */
const ADDRESSES_LABEL = "Start addresses";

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
	const startUrls = [...addresses, ...readFiles(flags, "url-file")];
	if (startUrls.length === 0) {
		throw new Error(`Which site? Give its address, as in "webspider ${command} https://example.com/".`);
	}
	const raw = { ...getRawOptions(command, flags), startUrls };
	try {
		// First without the places: a wrong option shouldn't wait for a browser to be found.
		const noPlaces: RunPlaces = { outputDir: "", browser: { name: "", path: "" } };
		const parseOptions = command === "check" ? parseCheckOptions : parseMirrorOptions;
		parseOptions(raw, noPlaces);
	} catch (err) {
		throw err instanceof OptionError ? new Error(`${getLabel(command, flags, err)} ${err.getProblem()}`) : err;
	}

	const places = getPlaces(command, flags, startUrls[0], surroundings);
	const output = { isJson: flags.has("json"), isQuiet: flags.has("quiet"), isVerbose: flags.has("verbose") };
	return command === "check"
		? { output, command, options: parseCheckOptions(raw, places), failOnBroken: flags.has("fail-on-broken") }
		: { output, command, options: parseMirrorOptions(raw, places) };
}

/** Get the values of the options that are settings of a check or a mirror, by the setting's name. */
function getRawOptions(command: CommandName, flags: FlagValues): RawOptions {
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
function getLabel(command: CommandName, flags: FlagValues, error: OptionError): string {
	const flag = getCommandFlags(command).find(({ option }) => option === error.getOption());
	if (!flag) return ADDRESSES_LABEL;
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
	command: CommandName,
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

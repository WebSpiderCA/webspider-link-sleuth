import type { CommandLine, CommandName, Flag, FlagValues } from "../types/commandLine";
import type { ParseArgsOptionsConfig } from "node:util";

import { parseArgs } from "node:util";

import { COMMAND_NAMES, FLAGS, getCommandFlags } from "./commandFlags";
import { findNearestName } from "./nearestName";
import { quoteValue } from "./optionError";

/** What asks for the help or the version in place of a command. */
const HELP_WORDS: ReadonlySet<string> = new Set(["--help", "-h", "help"]);
const VERSION_WORDS: ReadonlySet<string> = new Set(["--version", "-v", "version"]);
/** A value that looks like an option was probably forgotten. A negative number is just a wrong number. */
const OPTION_LIKE_PATTERN = /^-(?!\d)./;

/** What `parseArgs` finds for an option. */
type OptionToken = { name: string; rawName: string; value: string | undefined; inlineValue: boolean | undefined };

/**
 * Read the command line. What the values mean isn't looked at yet.
 * @param args What follows the program's name
 * @return What was asked for. It throws with one sentence when it can't be understood, without any value that may be a
 * secret
 */
export function parseCmdArgs(args: readonly string[]): CommandLine {
	const [first, ...rest] = args;
	if (first === undefined) return { kind: "help", topic: null };
	if (HELP_WORDS.has(first)) return { kind: "help", topic: rest[0] === undefined ? null : parseCommand(rest[0]) };
	if (VERSION_WORDS.has(first)) return { kind: "version" };

	const command = parseCommand(first);
	const flags = getCommandFlags(command);
	const { tokens } = parseArgs({
		args: rest,
		options: Object.fromEntries(flags.map((flag) => [flag.name, getParseRule(flag)])),
		// Its own messages repeat what was typed, which can be a secret.
		strict: false,
		allowPositionals: true,
		tokens: true,
	});
	const options = tokens.filter((token) => token.kind === "option");
	if (options.some(({ name }) => name === "help")) return { kind: "help", topic: command };
	const addresses = tokens.filter((token) => token.kind === "positional").map(({ value }) => value);
	return { kind: "run", command, flags: getFlagValues(command, options), addresses };
}

/**
 * Get how `parseArgs` reads an option. It has no `default` or `multiple`: only the tokens are used, which have every
 * value there was, and the defaults are those the app has too (`optionLimits.ts`).
 */
function getParseRule({ value, short }: Flag): ParseArgsOptionsConfig[string] {
	const type = value === undefined ? "boolean" : "string";
	return short === undefined ? { type } : { type, short };
}

/** Get the command somebody typed. It throws when there is no such command. */
function parseCommand(typed: string): CommandName {
	const command = COMMAND_NAMES.find((name) => name === typed);
	if (command) return command;
	if (typed.startsWith("-")) {
		throw new Error(
			'The first word must be a command: check, mirror or gui, as in "webspider check https://example.com/".',
		);
	}
	const nearest = findNearestName(typed, COMMAND_NAMES);
	const hint = nearest
		? `Did you mean ${nearest}?`
		: 'Use check, mirror or gui, as in "webspider check https://example.com/".';
	throw new Error(`There is no command ${quoteValue(typed)}. ${hint}`);
}

/**
 * Check the options and collect their values.
 * @param command The command they were given to
 * @param tokens The options in order
 * @return The values by option
 */
function getFlagValues(command: CommandName, tokens: readonly OptionToken[]): FlagValues {
	const values = new Map<string, string[]>();
	for (const { name, rawName, value, inlineValue } of tokens) {
		const flag = FLAGS.find((candidate) => candidate.name === name);
		if (!flag?.commands.includes(command)) throw new Error(describeUnknownFlag(command, rawName, flag));
		if (flag.value === undefined) {
			if (value !== undefined) throw new Error(`--${name} is a switch: it takes no value.`);
			values.set(name, []);
			continue;
		}
		if (!value?.trim() || (!inlineValue && OPTION_LIKE_PATTERN.test(value))) {
			const hint = value?.trim() ? ` When the value starts with a "-", write --${name}=<value>.` : "";
			throw new Error(`--${name} needs a value: ${flag.value}.${hint}`);
		}
		values.set(name, [...(flag.isList ? (values.get(name) ?? []) : []), value]);
	}
	return values;
}

/**
 * Say what is wrong with an option the command doesn't have.
 * @param command The command
 * @param rawName The option as it was typed, with its "-" or "--"
 * @param flag The option of another command with that name, when there is one
 * @return The message
 */
function describeUnknownFlag(command: CommandName, rawName: string, flag: Flag | undefined): string {
	if (flag) return `--${flag.name} is an option of "webspider ${flag.commands[0]}", not of "webspider ${command}".`;
	const names = getCommandFlags(command).map(({ name }) => name);
	const nearest = rawName.startsWith("--") ? findNearestName(rawName.slice(2), names) : null;
	const hint = nearest ? `Did you mean --${nearest}?` : `See "webspider ${command} --help".`;
	return `There is no option ${quoteValue(rawName)}. ${hint}`;
}

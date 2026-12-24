import type { CommandName, CrawlCommand, Flag } from "../types/commandLine";

import { APP_NAME, VERSION } from "./appInfo";
import { START_CODE_MINUTES } from "./appSession";
import { FLAG_GROUPS, getCommandFlags } from "./commandFlags";
import { APP_EXIT_CODE_TEXTS, EXIT_CODE_TEXTS } from "./exitCodes";
import { formatBytes } from "./format";
import { CHECK_DEFAULTS, MIRROR_DEFAULTS } from "./optionLimits";

/** The width of a standard terminal, and where the explanations of options and of exit codes start. */
const HELP_WIDTH = 80;
const TEXT_COLUMN = 30;
const CODE_TEXT_COLUMN = 7;
const INDENT = "  ";

/** What each command does, in one line. */
const COMMAND_TEXTS: Readonly<Record<CommandName, string>> = {
	check: "Check a website's links, and write a report",
	mirror: "Save a copy of a website that works offline",
	gui: "Do both in an app, which opens in your browser",
};
/** The settings whose default is a size. */
const SIZE_OPTIONS: ReadonlySet<string> = new Set(["maxFileBytes", "maxTotalBytes"]);

const PATTERN_LINES = [
	"With * (any text) or ? (one character), a pattern must match the whole",
	'address, or its path. Without them, it can be anywhere in it. "re:" starts a',
	"regular expression.",
];
const SECRET_LINES = [
	"Other users of this computer can see what is on a command line, and the shell",
	"remembers it. Put passwords, and headers and cookies that hold a secret, in a",
	"file that only you can read, and use --header-file, --cookie-file or",
	'--url-file. Empty lines in it are skipped, and those that start with a "#".',
];
const CANCEL_LINES = [
	"Ctrl+C ends a run early: the browser closes, and what was found so far is",
	"written. Press it again to stop at once, without a result.",
];

const APP_LINES = [
	"The app runs in this terminal until you press Ctrl+C. Checks and mirrors that",
	"still run then stop, and what they found so far is written. Press it again to",
	"stop at once, without their results. They write in the folder WebSpiderOut in",
	"your home folder.",
];
const APP_ACCESS_LINES = [
	"Only this computer can reach the app, and only the browser tab that was opened",
	"for you can use it. Press Enter in this terminal to open another one. An",
	`address that --no-open prints works once, within ${START_CODE_MINUTES} minutes. Don't share it:`,
	"whoever opens it first can use the app.",
];

const EXAMPLES: Readonly<Record<CrawlCommand, readonly string[]>> = {
	check: [
		"webspider check https://example.com/",
		"webspider check https://example.com/ --depth 3 --no-external -o report",
		'webspider check https://example.com/ --exclude "*/calendar/*" --fail-on-broken',
		"webspider check https://intranet.example/ --header-file headers.txt",
	],
	mirror: [
		"webspider mirror https://example.com/",
		"webspider mirror https://example.com/guide/ --no-parent -o guide",
		"webspider mirror https://example.com/ --reject zip,exe --max-total-size 500m",
	],
};

/**
 * Write the help.
 * @param topic The command it is about, or null for the program as a whole
 * @return The help, in lines of at most 80 characters
 */
export function renderHelp(topic: CommandName | null): string {
	if (topic === null) return renderProgramHelp();
	return topic === "gui" ? renderAppHelp() : renderCrawlHelp(topic);
}

/** Write what the program can do. */
function renderProgramHelp(): string {
	const commands = Object.entries(COMMAND_TEXTS).map(([name, text]): [string, string] => [
		`webspider ${name}${name === "gui" ? "" : " <address>"}`,
		text,
	]);
	return joinSections([
		[`${APP_NAME} ${VERSION}`],
		renderTable("Commands:", [
			...commands,
			["webspider help <command>", "Show a command's options"],
			["webspider --version", "Show the version"],
		]),
		renderBlock("Examples:", [EXAMPLES.check[0], EXAMPLES.mirror[0], "webspider gui", "webspider help check"]),
	]);
}

/** Write what the app is, and its options. */
function renderAppHelp(): string {
	return joinSections([
		renderTitle("gui"),
		renderBlock("Usage:", ["webspider gui [options]"]),
		...renderFlagGroups("gui"),
		renderBlock("While it runs:", APP_LINES),
		renderBlock("Who can use it:", APP_ACCESS_LINES),
		renderExitCodes(APP_EXIT_CODE_TEXTS),
	]);
}

/** Write what a check or a mirror does, and its options. */
function renderCrawlHelp(command: CrawlCommand): string {
	const exitCodes = EXIT_CODE_TEXTS.filter(([, text]) => command === "check" || !text.includes("--fail-on-broken"));
	return joinSections([
		renderTitle(command),
		renderBlock("Usage:", [`webspider ${command} <address> [more addresses] [options]`]),
		...renderFlagGroups(command),
		renderBlock("Patterns, for --include and --exclude:", PATTERN_LINES),
		renderBlock("Keeping secrets:", SECRET_LINES),
		renderBlock("Stopping:", CANCEL_LINES),
		renderExitCodes(exitCodes),
		renderBlock("Examples:", EXAMPLES[command]),
	]);
}

/** Write what a command is, for the top of its help. */
function renderTitle(command: CommandName): string[] {
	return [`${APP_NAME} ${VERSION}`, `${COMMAND_TEXTS[command]}.`];
}

/** Write a command's options, a table for each group. */
function renderFlagGroups(command: CommandName): string[][] {
	const flags = getCommandFlags(command);
	return Object.values(FLAG_GROUPS).map((group) =>
		renderTable(
			`${group}:`,
			flags.filter((flag) => flag.group === group).map((flag) => [getFlagTerm(flag), getFlagText(flag, command)]),
		),
	);
}

/** Write what the program's exit codes mean. */
function renderExitCodes(texts: typeof EXIT_CODE_TEXTS): string[] {
	return renderTable(
		"Exit codes:",
		texts.map(([code, text]) => [String(code), text]),
		CODE_TEXT_COLUMN,
	);
}

/** Get an option as it is typed, such as "-d, --depth <n>". Names without a short one line up with the others. */
function getFlagTerm({ name, short, value }: Flag): string {
	return `${short ? `-${short}, ` : "    "}--${name}${value ? ` ${value}` : ""}`;
}

/** Get what the help says about an option, with its default. */
function getFlagText({ help, option }: Flag, command: CommandName): string {
	const defaults: Readonly<Record<string, unknown>> = command === "check" ? CHECK_DEFAULTS : MIRROR_DEFAULTS;
	const value = option === undefined ? undefined : defaults[option];
	if (value === null) return `${help} (default: no limit)`;
	if (typeof value !== "number" && typeof value !== "string") return help;
	return `${help} (default: ${SIZE_OPTIONS.has(option ?? "") ? formatBytes(Number(value)) : value})`;
}

/**
 * Write a heading with a table of two columns.
 * @param heading The heading
 * @param rows The rows. A term that is too long for its column gets a line of its own
 * @param textColumn Where the second column starts
 * @return The lines, none when there are no rows
 */
function renderTable(
	heading: string,
	rows: readonly (readonly [term: string, text: string])[],
	textColumn = TEXT_COLUMN,
): string[] {
	const lines = rows.flatMap(([term, text]) => {
		const [firstLine, ...moreLines] = wrapText(text, HELP_WIDTH - textColumn);
		const start = `${INDENT}${term}`;
		const isLong = start.length > textColumn - INDENT.length;
		const pad = " ".repeat(textColumn);
		return [
			...(isLong ? [start, pad + firstLine] : [start.padEnd(textColumn) + firstLine]),
			...moreLines.map((line) => pad + line),
		];
	});
	return lines.length ? [heading, ...lines] : [];
}

/** Write a heading with lines below it. */
function renderBlock(heading: string, lines: readonly string[]): string[] {
	return [heading, ...lines.map((line) => INDENT + line)];
}

/** Put an empty line between sections, and leave out those without lines. */
function joinSections(sections: readonly (readonly string[])[]): string {
	return sections
		.filter((lines) => lines.length)
		.map((lines) => lines.join("\n"))
		.join("\n\n");
}

/**
 * Break a text into lines at its spaces.
 * @param text The text
 * @param width The longest line. A longer word gets a line of its own
 * @return The lines
 */
function wrapText(text: string, width: number): string[] {
	const lines: string[] = [];
	let line = "";
	for (const word of text.split(" ")) {
		if (line && line.length + 1 + word.length > width) {
			lines.push(line);
			line = word;
		} else {
			line = line ? `${line} ${word}` : word;
		}
	}
	return [...lines, line];
}

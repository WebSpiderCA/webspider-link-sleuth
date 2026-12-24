import type { SettingName } from "../src/app/settingFields";
import type { CommandName } from "../src/types/commandLine";

import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import packageJson from "../package.json";
import { SETTING_FIELDS } from "../src/app/settingFields";
import { getRunCfg } from "../src/lib/commandConfig";
import { FLAGS } from "../src/lib/commandFlags";
import { renderHelp } from "../src/lib/commandHelp";
import { parseCmdArgs } from "../src/lib/commandLine";
import { APP_EXIT_CODE_TEXTS, EXIT_CODE_TEXTS } from "../src/lib/exitCodes";
import { NUMBER_LIMITS } from "../src/lib/optionLimits";
import { PROJECT_ROOT } from "./bundles";

const README = "docs/README.md";
const DESIGN = "docs/DESIGN.md";

/** An option in the help: its short name, its name with its value, and the start of its text. */
const HELP_OPTION_PATTERN = /^ {2}(?:(-\w), | {4})(--\S+(?: \S+)*)(?: {2,}(.*))?$/;
/** Where a line of the help goes on with the text of the one above. */
const HELP_TEXT_PATTERN = /^ {30}(\S.*)$/;
/** The default at the end of an option's text. */
const DEFAULT_PATTERN = /\(default: (.+)\)$/;
/** The cells of a table's row end at a "|", but not at one with a "\" before it. */
const CELL_END_PATTERN = /(?<!\\)\|/;
/** Links and pictures: `[text](address)`, `src="…"`, and `srcset="…"` with one address. */
const LINK_PATTERN = /\]\(([^()\s]+)\)|\b(?:src|srcset|href)="([^"]+)"/g;
/** What isn't a file here: an address with a scheme. */
const SCHEME_PATTERN = /^[a-z][a-z\d+.-]*:/i;

/** What the program fills in when it prints a message, as the README quotes them: these parts aren't in the source. */
const MESSAGE_VALUE_PATTERN = /…|CHROME_PATH|: /;

/** The settings of the app that have another name than their option's setting. */
const APP_SETTINGS: ReadonlyMap<string, SettingName> = new Map<string, SettingName>([
	["browser", "browser"],
	["profile", "keepLogins"],
]);

/** Read a document, with the line ends of any system. */
function readDocument(path: string): string {
	return readFileSync(join(PROJECT_ROOT, path), "utf8").replaceAll("\r\n", "\n");
}

/** Remove what is in blocks of code: a "#" there is no heading, and brackets are no link. */
function removeCode(markdown: string): string {
	return markdown.replace(/^( *)```[^]*?^\1```$/gm, "");
}

/**
 * Get the rows of the table under a heading.
 * @param markdown The document
 * @param heading The heading's text. There must be one, with a table
 * @return The cells of each row, without the table's head
 */
function getTable(markdown: string, heading: string): string[][] {
	const lines = markdown.split("\n");
	const start = lines.findIndex((line) => /^#+ /.test(line) && line.replace(/^#+ /, "") === heading);
	const first = lines.findIndex((line, index) => index > start && line.startsWith("|"));
	if (start < 0 || first < 0) throw new Error(`No table under "${heading}".`);
	const end = lines.findIndex((line, index) => index > first && !line.startsWith("|"));
	// The first two lines are the head, and the line below it.
	return lines.slice(first + 2, end).map((line) =>
		line
			.split(CELL_END_PATTERN)
			.slice(1, -1)
			.map((cell) => cell.trim().replaceAll("\\|", "|")),
	);
}

/**
 * Get the options that a command's help shows.
 * @param command The command
 * @return Each option as the README writes it, such as "`-d`, `--depth <n>`", with its default, or "" without one
 */
function getHelpOptions(command: CommandName): Map<string, string> {
	const texts = new Map<string, string>();
	let term = "";
	for (const line of renderHelp(command).split("\n")) {
		const [, short, name, text = ""] = HELP_OPTION_PATTERN.exec(line) ?? [];
		const more = HELP_TEXT_PATTERN.exec(line)?.[1];
		if (name) {
			term = `${short ? `\`${short}\`, ` : ""}\`${name}\``;
			texts.set(term, text);
		} else if (more && term) {
			texts.set(term, `${texts.get(term)} ${more}`.trim());
		} else {
			term = "";
		}
	}
	return new Map([...texts].map(([option, text]) => [option, DEFAULT_PATTERN.exec(text)?.[1] ?? ""]));
}

/** Get the options in a table of the README, with their defaults. */
function getReadmeOptions(heading: string): string[][] {
	return getTable(readDocument(README), heading).map(([term, , defaultText]) => [term, defaultText]);
}

/** Get the messages in the README's table for troubleshooting: the cells that are nothing but code. */
function getQuotedMessages(): string[] {
	return getTable(readDocument(README), "Troubleshooting").flatMap(([cell]) => /^`([^`]+)`$/.exec(cell)?.[1] ?? []);
}

/** Get what the app calls an option's setting, or "" when it has none. */
function getAppLabel(term: string): string {
	const flag = FLAGS.find(({ name }) => term.split(/[` ]/).includes(`--${name}`));
	const setting = APP_SETTINGS.get(flag?.name ?? "") ?? flag?.option;
	return SETTING_FIELDS.find(({ name }) => name === setting)?.label ?? "";
}

/** Get the anchors that GitHub gives a document's headings. */
function getAnchors(markdown: string): Set<string> {
	const headings = removeCode(markdown).match(/^#+ .+$/gm) ?? [];
	return new Set(
		headings.map((heading) =>
			heading
				.replace(/^#+ /, "")
				.toLowerCase()
				.replace(/[^\p{L}\p{N}\s_-]/gu, "")
				.replaceAll(" ", "-"),
		),
	);
}

/**
 * Find the links of a document that lead nowhere in this repository.
 * @param path The document
 * @return The links as they are written
 */
function findDeadLinks(path: string): string[] {
	const markdown = readDocument(path);
	const links = [...removeCode(markdown).matchAll(LINK_PATTERN)].map(([, link, attribute]) => link ?? attribute);
	expect(links.length).toBeGreaterThan(0);
	return links.filter((link) => {
		if (SCHEME_PATTERN.test(link)) return false;
		const [file, anchor] = link.split("#");
		const target = file ? join(dirname(path), file) : path;
		if (!existsSync(join(PROJECT_ROOT, target))) return true;
		return anchor !== undefined && !getAnchors(readDocument(target)).has(anchor);
	});
}

describe("README.md", () => {
	const check = getHelpOptions("check");
	const mirror = getHelpOptions("mirror");

	it("has the options that checks and mirrors share, with their defaults", () => {
		const shared = [...check].filter(([term]) => mirror.has(term));
		const expected = shared.map(([term, checkDefault]) => {
			const mirrorDefault = mirror.get(term);
			return [term, checkDefault === mirrorDefault ? checkDefault : `check: ${checkDefault}; mirror: ${mirrorDefault}`];
		});
		expect(expected.length).toBeGreaterThan(0);
		expect(getReadmeOptions("For checks and mirrors")).toEqual(expected);
	});

	it.each([
		["Only for checks", check, mirror],
		["Only for mirrors", mirror, check],
		["For the app", getHelpOptions("gui"), new Map<string, string>()],
	])("has the options under '%s', with their defaults", (heading, options, others) => {
		const expected = [...options].filter(([term]) => !others.has(term));
		expect(expected.length).toBeGreaterThan(0);
		expect(getReadmeOptions(heading)).toEqual(expected);
	});

	it("has every option of the program", () => {
		const headings = ["For checks and mirrors", "Only for checks", "Only for mirrors", "For the app"];
		const terms = headings.flatMap(getReadmeOptions).map(([term]) => /--([\w-]+)/.exec(term)?.[1]);
		expect(new Set(terms)).toEqual(new Set(FLAGS.map(({ name }) => name)));
	});

	it.each(["For checks and mirrors", "Only for checks", "Only for mirrors"])(
		"names the app's settings under '%s' as the app does",
		(heading) => {
			const rows = getTable(readDocument(README), heading);
			expect(rows.map(([term, , , label]) => [term, label])).toEqual(rows.map(([term]) => [term, getAppLabel(term)]));
		},
	);

	it("has the exit codes and what they mean", () => {
		const crawlTexts = new Map(EXIT_CODE_TEXTS);
		const appTexts = new Map(APP_EXIT_CODE_TEXTS);
		const codes = [...new Set([...crawlTexts.keys(), ...appTexts.keys()])];
		const rows = getTable(readDocument(README), "Exit codes").map((cells) =>
			cells.map((cell) => cell.replaceAll("`", "")),
		);
		expect(rows).toEqual(codes.map((code) => [String(code), crawlTexts.get(code) ?? "", appTexts.get(code) ?? ""]));
	});

	it("has the limits of the numbers", () => {
		const { concurrency, timeoutMs, maxUrls } = NUMBER_LIMITS;
		const readme = readDocument(README);
		expect(readme).toContain(`How many pages to open at once, at most ${concurrency.max} |`);
		expect(readme).toContain(`At least ${timeoutMs.min} |`);
		expect(readme).toContain(`${maxUrls.max.toLocaleString("en")} is the most.`);
	});

	it("quotes messages that the program has", () => {
		const sources = globSync("src/**/*.ts", { cwd: PROJECT_ROOT }).filter((path) => !path.endsWith(".test.ts"));
		const code = sources.map(readDocument).join("\n");
		const messages = getQuotedMessages().filter((message) => !message.startsWith("--"));
		expect(messages.length).toBeGreaterThan(0);
		const parts = messages.flatMap((message) => message.split(MESSAGE_VALUE_PATTERN));
		expect(parts.filter((part) => !code.includes(part))).toEqual([]);
	});

	it("quotes what the program says of a timeout in seconds", () => {
		const commandLine = parseCmdArgs(["check", "https://example.com/", "--timeout", "60"]);
		if (commandLine.kind !== "run") throw new Error("It isn't a run.");
		const messages = getQuotedMessages().filter((message) => message.startsWith("--"));
		expect(messages).toHaveLength(1);
		expect(() => getRunCfg(commandLine)).toThrow(messages[0]);
	});

	it("names the app's settings for signing in as the app does", () => {
		const text = /^- \*\*In the app:\*\*[^]*?\n\n/m.exec(readDocument(README))?.[0].replace(/\s+/g, " ") ?? "";
		const labels = [...text.matchAll(/"([^"]+)"/g)].map(([, label]) => label);
		expect(labels.length).toBeGreaterThan(0);
		expect(SETTING_FIELDS.map(({ label }) => label)).toEqual(expect.arrayContaining(labels));
	});

	it("names the versions of Node that package.json allows", () => {
		// Such as "^22.22.1 || ^24.0.0": the first number of each, and the whole version when it isn't the first one.
		const versions = packageJson.engines.node.split(" || ").map((range) => range.replace("^", ""));
		const names = versions.map((version) => {
			const [major] = version.split(".");
			return version === `${major}.0.0` ? major : `${major} (${version} or newer)`;
		});
		expect(readDocument(README)).toContain(`${names.slice(0, -1).join(", ")} or ${names.at(-1)}.`);
	});
});

describe.each([README, DESIGN])("the links of %s", (path) => {
	it("lead to files and headings that exist", () => {
		expect(findDeadLinks(path)).toEqual([]);
	});
});

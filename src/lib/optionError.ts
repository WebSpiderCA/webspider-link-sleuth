import { shortenText, toSingleLine } from "./format";
import { redactText } from "./redact";

/** The longest value repeated in a message. */
const MAX_VALUE_LENGTH = 80;
/** Everything up to an "@": in an address without its scheme, that is a user name and password. */
const BEFORE_AT_PATTERN = /^.*@/;

/**
 * OptionError says which setting is wrong and what is wrong with it. Its problem follows the setting's name, so that
 * each caller can use its own: "--depth" on the command line, "Depth" in the app.
 */
export class OptionError extends Error {
	private option: string;
	private problem: string;

	/**
	 * Create the error.
	 * @param option The setting, as `CheckOptions` and `MirrorOptions` name it
	 * @param problem What is wrong, as the rest of a sentence: "must be a whole number from 1 to 32."
	 */
	public constructor(option: string, problem: string) {
		super(`${option} ${problem}`);
		this.name = "OptionError";
		this.option = option;
		this.problem = problem;
	}

	/** Get the setting, as `CheckOptions` and `MirrorOptions` name it. */
	public getOption(): string {
		return this.option;
	}

	/** Get what is wrong, as the rest of a sentence that starts with the setting's name. */
	public getProblem(): string {
		return this.problem;
	}
}

/**
 * Quote a value in a message about it.
 * @param value What was given
 * @return The value in quotes: one short line, without secrets
 */
export function quoteValue(value: string): string {
	const text = redactText(toSingleLine(value).replace(BEFORE_AT_PATTERN, "<SECRET>@"));
	return `"${shortenText(text, MAX_VALUE_LENGTH)}"`;
}

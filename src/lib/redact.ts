import { isRecord } from "./typeGuards";

/** What replaces a secret. */
const REDACTED = "<SECRET>";

/** Words that make a name secret wherever they are in it, such as `sessionid` or `X-Csrf-Token`. */
const SECRET_WORD_PATTERN =
	/pass(?:word|wd|phrase|code)|secret|token|cookie|credential|authori[sz]ation|signature|sess(?:ion|id)|jwt/;
/** Words that make a name secret only on their own, such as `x-api-key`: not `keyboard`, `author` or `headed`. */
const SECRET_WHOLE_WORD_PATTERN = /(?<![a-z])(?:(?:api|access|private)?key|auth|header|pass|pwd|sid|sig)s?(?![a-z])/;
/** Where a new word starts inside a camelCase name. */
const CAMEL_CASE_PATTERN = /([a-z\d])(?=[A-Z])/g;

/** The user name and password in an address, with or without its scheme: everything between its slashes and an "@". */
const CREDENTIALS_PATTERN = /((?:https?|wss?|ftp):[\\/]+|[\\/]{2})[^\s\\/?#]*@/gi;
/**
 * A name and what separates it from its value: `Cookie: `, `"token":`, `api_key=` or `password = `. A host name and
 * port after "//" aren't one. The lookbehind makes every try start at a whole name, so long names can't make this slow.
 */
const LABEL_PATTERN = /(?<![\w[\]%-]|\/\/)([\w[\]%-]+)["']?[ \t]*(?::(?!\/\/)|=)[ \t]*/g;
/** The value right after "=": in quotes, or up to what ends it in an address or a cookie. `Bearer` is only its start. */
const ASSIGNED_VALUE_PATTERN = /"[^"\r\n]*"?|'[^'\r\n]*'?|(?:(?:bearer|basic)[ \t]+)?[^\s&;#"'<>]*/iy;
/** The value after ":", as in a header, or after "=" and a space, as in a settings file: the rest of the line. */
const LINE_VALUE_PATTERN = /[^\r\n]*/y;
/** A header's token without the header's name, or an ordinary word there, such as in "basic authentication". */
const BARE_TOKEN_PATTERN = /\b(bearer|basic)([ \t]+)([\w+/.~-]+=*)/gi;
/** A token at least this long is hidden whatever it looks like: few words are longer than "authentication". */
const MIN_TOKEN_LENGTH = 16;
/** What a shorter token has and an ordinary word hasn't: a digit, or upper case after lower case or before it. */
const TOKEN_SHAPE_PATTERN = /\d|[a-z][A-Z]|[A-Z]{2}[a-z]/;

/**
 * Hide the secrets in a text for the log or an error message: user names and passwords in addresses, and the values of
 * headers, query parameters and settings that are named like a secret. It hides too much rather than too little.
 * @param text The text
 * @return The text with each secret replaced by "<SECRET>"
 */
export function redactText(text: string): string {
	return redactLabelledValues(text.replace(CREDENTIALS_PATTERN, `$1${REDACTED}@`)).replace(
		BARE_TOKEN_PATTERN,
		(match, scheme: string, space: string, token: string) =>
			token.length >= MIN_TOKEN_LENGTH || TOKEN_SHAPE_PATTERN.test(token) ? scheme + space + REDACTED : match,
	);
}

/**
 * Copy plain data, such as a config, without its secrets. Everything under a name like "cookies" or "headers" is
 * hidden, and other texts go through redactText. Names, and values that are empty, null, true or false, are kept.
 * @param value Plain data: what JSON can hold
 * @return The copy
 */
export function redactValue(value: unknown): unknown {
	return copyRedacted(value, false);
}

/**
 * Copy plain data, with its secrets replaced.
 * @param value The data
 * @param isSecret Whether it is under a secret name, so that every text and number in it is hidden
 * @return The copy
 */
function copyRedacted(value: unknown, isSecret: boolean): unknown {
	if (Array.isArray(value)) return value.map((item) => copyRedacted(item, isSecret));
	if (isRecord(value)) {
		return Object.fromEntries(
			Object.entries(value).map(([name, item]) => [name, copyRedacted(item, isSecret || isSecretName(name))]),
		);
	}
	if (isSecret && (typeof value === "string" || typeof value === "number")) return value === "" ? value : REDACTED;
	return typeof value === "string" ? redactText(value) : value;
}

/**
 * Hide the values that follow a secret name.
 * @param text The text
 * @return The text with those values replaced
 */
function redactLabelledValues(text: string): string {
	let redacted = "";
	let doneIndex = 0;
	for (const match of text.matchAll(LABEL_PATTERN)) {
		if (match.index < doneIndex || !isSecretName(match[1])) continue;
		const valueIndex = match.index + match[0].length;
		const pattern = match[0].endsWith("=") ? ASSIGNED_VALUE_PATTERN : LINE_VALUE_PATTERN;
		pattern.lastIndex = valueIndex;
		const value = pattern.exec(text)?.[0];
		if (!value) continue;
		redacted += text.slice(doneIndex, valueIndex) + REDACTED;
		doneIndex = valueIndex + value.length;
	}
	return redacted + text.slice(doneIndex);
}

/**
 * Check whether a header, parameter or setting is named like something secret.
 * @param name The name, in any style: camelCase, snake_case or with hyphens
 * @return True when its value must not be shown
 */
function isSecretName(name: string): boolean {
	const words = name.replace(CAMEL_CASE_PATTERN, "$1 ").toLowerCase();
	return SECRET_WORD_PATTERN.test(words) || SECRET_WHOLE_WORD_PATTERN.test(words);
}

import { quoteValue } from "./optionError";
import { getUrlKey } from "./url";

/** What a filter pattern starts with when the rest is a regular expression. */
const REGEX_PREFIX = "re:";
/** Any text, including none, in a pattern that isn't a regular expression. */
const ANY_TEXT = "*";
/** Any one character in a pattern that isn't a regular expression. */
const ANY_CHARACTER = "?";

/** Says whether a text matches one pattern. */
type TextMatcher = (text: string) => boolean;

/**
 * Turn the include and exclude patterns into one check. Start addresses are exempt, which is the caller's to apply.
 * @param include Patterns of which an address must match at least one. Empty means every address
 * @param exclude Patterns an address must not match
 * @return A function that returns true when an address may be crawled. It throws here, not there, on a bad pattern
 */
export function compileUrlFilter(include: readonly string[], exclude: readonly string[]): (url: URL) => boolean {
	const included = include.map(compilePattern);
	const excluded = exclude.map(compilePattern);
	return (url) => {
		const texts = [getUrlKey(url), url.pathname + url.search];
		if (excluded.some((matches) => texts.some(matches))) return false;
		return !included.length || included.some((matches) => texts.some(matches));
	};
}

/**
 * Turn one pattern into a function that tests a text.
 * @param pattern "re:" and a regular expression, a text with wildcards, or a text to find anywhere
 * @return The function
 */
function compilePattern(pattern: string): TextMatcher {
	// An empty text is in every address, so an empty exclude pattern would silently skip the whole site.
	if (!pattern.trim() || pattern === REGEX_PREFIX) {
		throw new Error("A filter pattern is empty. Leave it out, or give it the text to look for.");
	}
	if (pattern.startsWith(REGEX_PREFIX)) {
		const regex = compileRegex(pattern);
		return (text) => regex.test(text);
	}
	const lowerPattern = pattern.toLowerCase();
	if (!pattern.includes(ANY_TEXT) && !pattern.includes(ANY_CHARACTER)) {
		return (text) => text.toLowerCase().includes(lowerPattern);
	}
	return (text) => matchesWildcards(text.toLowerCase(), lowerPattern);
}

/**
 * Compile the regular expression in a "re:" pattern.
 * @param pattern The whole pattern, prefix included
 * @return The regular expression
 */
function compileRegex(pattern: string): RegExp {
	try {
		return new RegExp(pattern.slice(REGEX_PREFIX.length));
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		// Its message repeats the pattern, which can hold a login. The reason comes last.
		const reason = msg.split(": ").at(-1);
		throw new Error(
			`The filter pattern ${quoteValue(pattern)} isn't valid. Fix the part after "${REGEX_PREFIX}": ${reason}.`,
			{ cause: err },
		);
	}
}

/**
 * Match a whole text against a pattern with wildcards. After a mismatch only the latest "*" is tried again, one
 * character further on, so the time is at most text length × pattern length. A regular expression would try them all.
 * @param text The text
 * @param pattern The pattern
 * @return True when the whole text matches
 */
function matchesWildcards(text: string, pattern: string): boolean {
	let textIndex = 0;
	let patternIndex = 0;
	let latestStarIndex = -1;
	let starEndIndex = 0;
	while (textIndex < text.length) {
		const expected = pattern[patternIndex];
		if (expected === ANY_TEXT) {
			latestStarIndex = patternIndex++;
			starEndIndex = textIndex;
		} else if (expected === ANY_CHARACTER || expected === text[textIndex]) {
			patternIndex++;
			textIndex++;
		} else if (latestStarIndex >= 0) {
			patternIndex = latestStarIndex + 1;
			textIndex = ++starEndIndex;
		} else {
			return false;
		}
	}
	while (pattern[patternIndex] === ANY_TEXT) patternIndex++;
	return patternIndex === pattern.length;
}

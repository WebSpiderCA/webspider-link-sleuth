/** The white space of the HTML standard. JavaScript's own trim also takes others, which are part of an address. */
const HTML_SPACES: ReadonlySet<string> = new Set(["\t", "\n", "\f", "\r", " "]);

/**
 * Remove the white space around a text as a browser does for an address in an attribute. A no-break space stays: with
 * it, the address leads somewhere else.
 * @param text The text
 * @return The text without the white space around it
 */
export function trimHtmlSpace(text: string): string {
	// Not a pattern such as / +$/: its time grows with the square of a long run of spaces.
	let start = 0;
	let end = text.length;
	while (start < end && HTML_SPACES.has(text[start])) start++;
	while (end > start && HTML_SPACES.has(text[end - 1])) end--;
	return text.slice(start, end);
}

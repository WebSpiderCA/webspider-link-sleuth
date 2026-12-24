/** Characters with a meaning in HTML and XML. `&#39;` is used because `&apos;` isn't in HTML 4. */
const MARKUP_ESCAPES: Readonly<Record<string, string>> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};
const MARKUP_PATTERN = /[&<>"']/g;

/** Characters XML 1.0 forbids, even escaped. With the "u" flag, the surrogates match only when unpaired. */
const INVALID_XML_PATTERN = /[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]/gu;
/** Unicode's mark for a character that can't be shown. */
const REPLACEMENT_CHARACTER = "\ufffd";

/** Characters that could end a script element or start a comment in it, and line ends that old scripts can't hold. */
const SCRIPT_PATTERN = /[<>&\u2028\u2029]/g;

/**
 * Where a spreadsheet would start a formula: `=`, `+`, `-` or `@`, or their full-width forms, at the start of a cell
 * and after any white space. A `;`, tab or line break inside a field can start a cell too, when the spreadsheet's separator
 * isn't a comma. Quotes don't hide a formula there: the doubled quotes of the field are then an empty quoted text.
 */
const FORMULA_START_PATTERN = /(?<![^;\t\r\n])(?=[ \f\v\u00a0"]*[=+\-@\uff0b\uff0d\uff1d\uff20])/g;
/** Makes a spreadsheet read a cell as text. */
const TEXT_CELL_MARK = "'";
/** What a CSV field needs quotes for. The `;` and tab are for spreadsheets that split there. */
const CSV_QUOTED_PATTERN = /[",;\t\r\n]|^ | $/;

/**
 * Escape a text for HTML, both between tags and in an attribute value. The attribute value must be in quotes.
 * @param text The text
 * @return The escaped text
 */
export function escapeHtml(text: string): string {
	return text.replace(MARKUP_PATTERN, (character) => MARKUP_ESCAPES[character]);
}

/**
 * Escape a text for XML, both between tags and in an attribute value in quotes.
 * @param text The text
 * @return The escaped text, with U+FFFD for each character XML doesn't allow
 */
export function escapeXml(text: string): string {
	return escapeHtml(text.replace(INVALID_XML_PATTERN, REPLACEMENT_CHARACTER));
}

/**
 * Write a value as JSON that can stand inside a script element. Use `<script type="application/json">` and JSON.parse.
 * @param value Plain data
 * @return The JSON. What JSON can't hold, such as undefined or a function, becomes null
 */
export function toScriptJson(value: unknown): string {
	const json = JSON.stringify(value) as string | undefined;
	return (json ?? "null").replace(
		SCRIPT_PATTERN,
		(character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}

/**
 * Write one CSV field, so that no spreadsheet runs its text as a formula.
 * @param value The field. Null, undefined and NaN are left empty
 * @return The field, in quotes when it needs them. Numbers stay numbers, negative ones too
 */
export function escapeCsvField(value: string | number | null | undefined): string {
	if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
	const text = (value ?? "").replace(FORMULA_START_PATTERN, TEXT_CELL_MARK);
	return CSV_QUOTED_PATTERN.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

import type { HtmlTag } from "./htmlTags";

import { readTags } from "./htmlTags";

/** What a text is, which says where its own label can be. */
type TextKind = "html" | "css" | "other";

type DecodeOptions = {
	kind: TextKind;
	/** The `Content-Type` header, parameters included. "" when there was none. */
	contentType: string;
	/** What to use when neither the header nor the text says it: for scripts and CSS, the character set of their page. */
	fallbackCharset?: string;
};

type DecodedText = {
	/** The text without its byte order mark. */
	text: string;
	/** The name of its character set, such as "windows-1252". */
	charset: string;
};

/** What browsers use for a page without a label. */
const DEFAULT_HTML_CHARSET = "windows-1252";
const DEFAULT_CHARSET = "utf-8";
/** The character sets a byte order mark stands for. */
const BYTE_ORDER_MARKS: readonly { bytes: readonly number[]; charset: string }[] = [
	{ bytes: [0xef, 0xbb, 0xbf], charset: "utf-8" },
	{ bytes: [0xfe, 0xff], charset: "utf-16be" },
	{ bytes: [0xff, 0xfe], charset: "utf-16le" },
];
/** The mark in a decoded text. */
const BYTE_ORDER_MARK = "\ufeff";

/** A label that can be read byte by byte can't be right about these. The HTML standard says what to use instead. */
const IMPOSSIBLE_LABELS: ReadonlyMap<string, string> = new Map([
	["utf-16le", "utf-8"],
	["utf-16be", "utf-8"],
]);
/** Not in Node. The HTML standard says to read it as this in a label. */
const USER_DEFINED_PATTERN = /^\s*x-user-defined\s*$/i;

/** The character set in a `Content-Type` header. In quotes it is all that is between them, spaces included. */
const HEADER_CHARSET_PATTERN = /;\s*charset\s*=\s*"?((?<=")[^"]*|[^\s;"]+)/i;
/** The one in a `<meta http-equiv="content-type">`, by the HTML standard's rules: the same, but a quote must be closed. */
const META_CHARSET_PATTERN =
	/(charset\s*=\s*(?:"(?=[^"]*")|'(?=[^']*')|(?=[^"'])))((?<=")[^"]+|(?<=')[^']+|[^\s;"']+)/i;
/** The character set in an XML declaration. It counts only at the very start, and in Chrome only without spaces. */
const XML_ENCODING_PATTERN = /^(<\?xml[^>]*?\sencoding\s*=\s*(?:"(?=[^\s"'>]+")|'(?=[^\s"'>]+')))([^\s"'>]+)/;
/** The one way of writing it that counts, at the very start of a style sheet. Here too, Chrome wants no spaces. */
const CSS_CHARSET_PATTERN = /^(@charset ")([^\s"]+)(?=";)/;
/** How much of a text Chrome looks through for a label. In a page, also the rest of its head. */
const LABEL_SEARCH_LENGTH = 1024;
/** The tags that can be in a head. Any other one ends it. */
const HEAD_TAGS: ReadonlySet<string> = new Set(
	"html head title base link meta style script noscript template".split(" "),
);
const NON_ASCII_PATTERN = /[^\x00-\x7f]/;

/**
 * Read bytes as text the way a browser does: by the byte order mark, or else the header, the text's own label, the
 * fallback and the default. A character set that isn't known is passed over.
 * @param bytes What was downloaded
 * @param options What is known about it
 * @return The text and its character set. Bytes that are wrong in that set become U+FFFD
 */
export function decodeText(bytes: Uint8Array, { kind, contentType, fallbackCharset }: DecodeOptions): DecodedText {
	const mark = BYTE_ORDER_MARKS.find((candidate) => candidate.bytes.every((byte, index) => bytes[index] === byte));
	const charset =
		mark?.charset ??
		findCharset(HEADER_CHARSET_PATTERN.exec(contentType)?.[1]) ??
		findLabel(bytes, kind) ??
		findCharset(fallbackCharset) ??
		(kind === "html" ? DEFAULT_HTML_CHARSET : DEFAULT_CHARSET);
	return { text: new TextDecoder(charset).decode(bytes), charset };
}

/**
 * Make the bytes to save a text as. Text that isn't plain ASCII gets a byte order mark: a file on disk has no header,
 * and the mark counts before any label, so every browser reads it as UTF-8.
 * @param text The text
 * @return The bytes in UTF-8
 */
export function encodeText(text: string): Uint8Array {
	const needsMark = NON_ASCII_PATTERN.test(text) && !text.startsWith(BYTE_ORDER_MARK);
	return new TextEncoder().encode(needsMark ? BYTE_ORDER_MARK + text : text);
}

/**
 * Change the character set in a content type, as in `<meta http-equiv="content-type">`, to UTF-8.
 * @param contentType The content type
 * @return The new one, or the same when it names no character set or UTF-8 already
 */
export function setContentTypeCharset(contentType: string): string {
	return setCharset(contentType, META_CHARSET_PATTERN);
}

/**
 * Change the character set in the XML declaration at the start of a page to UTF-8.
 * @param html The page
 * @return The page, or the same when it has no such declaration
 */
export function setXmlCharset(html: string): string {
	return setCharset(html, XML_ENCODING_PATTERN);
}

/**
 * Change the `@charset` at the start of a style sheet to UTF-8.
 * @param css The CSS
 * @return The CSS, or the same when it has none
 */
export function setCssCharset(css: string): string {
	return setCharset(css, CSS_CHARSET_PATTERN);
}

/** Check whether a label means UTF-8. */
export function isUtf8Label(label: string): boolean {
	return findCharset(label) === DEFAULT_CHARSET;
}

/** Change the label a pattern finds to UTF-8, unless it says so already. */
function setCharset(text: string, pattern: RegExp): string {
	return text.replace(pattern, (whole, before: string, label: string) =>
		isUtf8Label(label) ? whole : before + DEFAULT_CHARSET,
	);
}

/**
 * Get the name of the character set a label stands for.
 * @param label The label, such as "latin1"
 * @return The name, or null when there is no label or Node doesn't know it
 */
function findCharset(label: string | undefined): string | null {
	if (!label) return null;
	try {
		return new TextDecoder(label).encoding;
	} catch {
		// TextDecoder throws on a label it doesn't know: that is an answer here, not a failure.
		return null;
	}
}

/**
 * Find the character set that a text itself names.
 * @param bytes The text
 * @param kind What it is
 * @return The character set, or null when it names none
 */
function findLabel(bytes: Uint8Array, kind: TextKind): string | null {
	if (kind === "other") return null;
	const searchLength = kind === "css" ? Math.min(bytes.byteLength, LABEL_SEARCH_LENGTH) : bytes.byteLength;
	// Every byte as one character, so that places in the text are places in the bytes.
	const text = Buffer.from(bytes.buffer, bytes.byteOffset, searchLength).toString("latin1");
	const label = kind === "css" ? CSS_CHARSET_PATTERN.exec(text)?.[2] : findHtmlLabel(text);
	if (label === undefined) return null;
	if (USER_DEFINED_PATTERN.test(label)) return DEFAULT_HTML_CHARSET;
	const charset = findCharset(label);
	return charset === null ? null : (IMPOSSIBLE_LABELS.get(charset) ?? charset);
}

/**
 * Find the label of a page that a browser would use.
 * @param html The page
 * @return The label as written, or undefined when it has none
 */
function findHtmlLabel(html: string): string | undefined {
	let isInHead = true;
	// Chrome looks inside a <noscript> too, so this reads the page as a browser without scripts.
	for (const tag of readTags(html, false)) {
		if (!HEAD_TAGS.has(tag.name)) isInHead = false;
		if (!isInHead && tag.start >= LABEL_SEARCH_LENGTH) break;
		const label = getMetaLabel(tag);
		if (label !== undefined && (USER_DEFINED_PATTERN.test(label) || findCharset(label) !== null)) return label;
	}
	// Last: a <meta> counts before it.
	return XML_ENCODING_PATTERN.exec(html)?.[2];
}

/**
 * Get the character set a `<meta>` names.
 * @param tag Any tag
 * @return The label as written, or undefined when the tag names none
 */
function getMetaLabel({ name, attributes }: HtmlTag): string | undefined {
	if (name !== "meta") return undefined;
	const label = attributes.get("charset")?.value;
	if (label !== undefined) return label;
	if (attributes.get("http-equiv")?.value.toLowerCase() !== "content-type") return undefined;
	return META_CHARSET_PATTERN.exec(attributes.get("content")?.value ?? "")?.[2];
}

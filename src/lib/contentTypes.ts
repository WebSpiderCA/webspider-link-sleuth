/** What a browser shows as a page. */
const HTML_TYPES: ReadonlySet<string> = new Set(["text/html", "application/xhtml+xml"]);
const XHTML_TYPE = "application/xhtml+xml";
const CSS_TYPE = "text/css";
/** What a browser runs as a script. The older names are still common. */
const SCRIPT_TYPES: ReadonlySet<string> = new Set([
	"text/javascript",
	"application/javascript",
	"application/x-javascript",
	"text/ecmascript",
	"application/ecmascript",
]);
/** An archive that is a gzip file itself. */
const GZIP_TYPES: ReadonlySet<string> = new Set([
	"application/gzip",
	"application/x-gzip",
	"application/x-gtar-compressed",
]);

/**
 * Get what a `Content-Type` header names.
 * @param header The header, or "" when there is none
 * @return Such as "text/html", in lower case and without parameters
 */
export function getMediaType(header: string): string {
	return header.split(";", 1)[0].trim().toLowerCase();
}

/** Check whether a `Content-Type` header is that of a page. */
export function isHtmlType(header: string): boolean {
	return HTML_TYPES.has(getMediaType(header));
}

/** Check whether a `Content-Type` header is that of a page in XML. */
export function isXhtmlType(header: string): boolean {
	return getMediaType(header) === XHTML_TYPE;
}

/** Check whether a `Content-Type` header is that of a style sheet. */
export function isCssType(header: string): boolean {
	return getMediaType(header) === CSS_TYPE;
}

/** Check whether a `Content-Type` header is that of a script. */
export function isScriptType(header: string): boolean {
	return SCRIPT_TYPES.has(getMediaType(header));
}

/** Check whether a `Content-Type` header is that of a gzip archive. */
export function isGzipType(header: string): boolean {
	return GZIP_TYPES.has(getMediaType(header));
}

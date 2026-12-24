import type { RewriteContext, RewriteResult } from "../types/mirror";
import type { MirrorItem, SavedContent } from "./mirrorPlan";

import { decodeText, encodeText } from "./charset";
import { getMediaType, isCssType, isHtmlType, isScriptType, isXhtmlType } from "./contentTypes";
import { rewriteCss } from "./cssRewriter";
import { rewriteHtml } from "./htmlRewriter";
import { getUrlExtension } from "./url";

/** The largest page or style sheet to read for its links: all of it is in memory then. */
export const MAX_TEXT_BYTES = 20 * 1024 * 1024;
const CSS_TYPE = "text/css";
/** What XML is in when it doesn't say, whatever the page that links to it is in. */
const XML_CHARSET = "utf-8";
/** Scripts are also sent with types that say nothing. */
const SCRIPT_EXTENSIONS: ReadonlySet<string> = new Set(["js", "mjs"]);

/** A text that is saved in UTF-8, whatever character set the site sent it in. */
export type TextKind = "html" | "css" | "script";

/** What says how a saved file is used. */
type UsedFile = Pick<MirrorItem, "url" | "isCss">;
type ContentInfo = Pick<SavedContent, "contentType" | "form">;

/**
 * Get what kind of text a saved file is.
 * @param item Its address, and how pages use it
 * @param contentType Its `Content-Type` header
 * @return The kind, or null when it is saved as it came
 */
export function getTextKind({ url, isCss }: UsedFile, contentType: string): TextKind | null {
	// A page stays one, whatever uses it.
	if (isHtmlType(contentType)) return "html";
	if (isCss || isCssType(contentType)) return "css";
	return isScriptType(contentType) || SCRIPT_EXTENSIONS.has(getUrlExtension(new URL(url))) ? "script" : null;
}

/**
 * Get the content type that decides a saved file's ending. Chrome refuses a style sheet from disk that doesn't end in
 * ".css", whatever the site called it.
 * @param kind What kind of text it is
 * @param contentType Its `Content-Type` header
 * @return Such as "text/css"
 */
export function getNamingType(kind: TextKind | null, contentType: string): string {
	return kind === "css" ? CSS_TYPE : getMediaType(contentType);
}

/**
 * Make a saved text work from disk: in UTF-8, and with links to the other saved files.
 * @param bytes What was saved
 * @param info What it is, and the character set to read it in when it doesn't say
 * @param context Where it is saved, and what else was. Null leaves the links as they are
 * @return The new bytes, and how many links now lead to a saved file
 */
export function convertText(
	bytes: Uint8Array,
	info: ContentInfo & { kind: TextKind; charset: string | undefined },
	context: RewriteContext | null,
): { bytes: Uint8Array; linkCount: number } {
	const { kind, contentType, charset } = info;
	const { text } = decodeText(bytes, {
		kind: kind === "script" ? "other" : kind,
		contentType,
		fallbackCharset: isXhtmlType(contentType) ? XML_CHARSET : charset,
	});
	const result = context === null ? { text, linkCount: 0 } : rewriteLinks(text, kind, context);
	return { bytes: encodeText(result.text), linkCount: result.linkCount };
}

/** Rewrite the links in a text. Those in scripts stay as they are. */
function rewriteLinks(text: string, kind: TextKind, context: RewriteContext): RewriteResult {
	if (kind === "html") return rewriteHtml(text, context);
	return kind === "css" ? rewriteCss(text, context) : { text, linkCount: 0 };
}

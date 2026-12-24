import type { ExtractedPage, PageLinkKind } from "../types/browser";
import type { InvalidLink } from "../types/report";

import { findCssLinks } from "./css";
import { getUrlExtension, getUrlKey, parseHttpUrl } from "./url";

/** What makes a file a style sheet: its extension, or the `rel` of the link to it. */
const CSS_EXTENSION = "css";
const STYLESHEET_REL = "stylesheet";
/** The `tag` of links in style sheets and styles. */
const CSS_TAG = "css";
/** The scheme of mail links, the only one besides http and https whose addresses are kept. */
const MAIL_PROTOCOL = "mailto:";

/**
 * The scheme an address starts with. Data addresses can have millions of characters, so those with a scheme that is
 * never requested aren't parsed.
 */
const SCHEME_PATTERN = /^[a-z][a-z\d+.-]*:/i;
const PARSED_SCHEMES: ReadonlySet<string> = new Set(["http:", "https:", MAIL_PROTOCOL]);

/** A link to an address, resolved. */
export type FoundLink = {
	/** An http, https or mailto address, its fragment included. */
	url: URL;
	kind: PageLinkKind;
	/** The address of the document or style sheet it is in, as its key. */
	from: string;
	/** What a person would call the link. Empty when there is nothing. */
	text: string;
	/** The element, or "css". */
	tag: string;
	/** Whether it is used as a style sheet, which can load more files. */
	isCss: boolean;
};

/** What a page or a style sheet links to. */
export type FoundLinks = {
	links: FoundLink[];
	invalid: InvalidLink[];
	/** The scheme of each link that can't be requested, such as "tel:". */
	ignoredSchemes: string[];
};

/** A link before its address is read. */
type RawLink = Omit<FoundLink, "url"> & { raw: string; base: string };

/**
 * Get what a page links to, its styles and the site's own frames included. Frames of other sites, such as adverts, are
 * left out: what they link to isn't this site's.
 * @param content What was read of the page
 * @param pageUrl The page's address, as its key
 * @param isOwnUrl Says which addresses belong to the site
 * @return The links in order
 */
export function findPageLinks(content: ExtractedPage, pageUrl: string, isOwnUrl: (url: URL) => boolean): FoundLinks {
	const found: FoundLinks = { links: [], invalid: [], ignoredSchemes: [] };
	// Found once for each document: a page can have thousands of links.
	const sources = new Map<string, string | null>([[content.url, pageUrl]]);
	const getSource = (frameUrl: string): string | null => {
		let source = sources.get(frameUrl);
		if (source === undefined) {
			const url = parseHttpUrl(frameUrl);
			// A frame without an address of its own, such as one a script fills, is a part of the page.
			if (!url) source = pageUrl;
			else source = isOwnUrl(url) ? getUrlKey(url) : null;
			sources.set(frameUrl, source);
		}
		return source;
	};

	for (const { raw, base, frameUrl, kind, tag, text, rel } of content.links) {
		const from = getSource(frameUrl);
		if (from === null) continue;
		const isCss = kind === "asset" && rel.split(" ").includes(STYLESHEET_REL);
		addLink(found, { raw, base: getBase(base, pageUrl), kind, from, text, tag, isCss });
	}
	for (const { css, base, frameUrl } of content.styles) {
		const from = getSource(frameUrl);
		if (from !== null) addCssLinks(found, css, getBase(base, pageUrl), from);
	}
	return found;
}

/**
 * Get what a style sheet links to.
 * @param css Its text
 * @param cssUrl Its address, as its key
 * @return The links in order
 */
export function findCssFileLinks(css: string, cssUrl: string): FoundLinks {
	const found: FoundLinks = { links: [], invalid: [], ignoredSchemes: [] };
	addCssLinks(found, css, cssUrl, cssUrl);
	return found;
}

/**
 * Add the links in CSS.
 * @param found Gets them
 * @param css The CSS
 * @param base What its addresses are relative to
 * @param from Where it is
 */
function addCssLinks(found: FoundLinks, css: string, base: string, from: string): void {
	for (const { url: raw, isImport } of findCssLinks(css)) {
		addLink(found, { raw, base, kind: "asset", from, text: "", tag: CSS_TAG, isCss: isImport });
	}
}

/**
 * Read a link's address, and add it to where it belongs.
 * @param found Gets it
 * @param link The link
 */
function addLink(found: FoundLinks, { raw, base, ...link }: RawLink): void {
	const scheme = SCHEME_PATTERN.exec(raw)?.[0].toLowerCase();
	if (scheme && !PARSED_SCHEMES.has(scheme)) {
		found.ignoredSchemes.push(scheme);
		return;
	}
	if (!URL.canParse(raw, base)) {
		found.invalid.push({ raw, from: link.from, text: link.text });
		return;
	}
	const url = new URL(raw, base);
	// A line break in the scheme hides it from the pattern above, but not from a browser.
	if (!PARSED_SCHEMES.has(url.protocol)) {
		found.ignoredSchemes.push(url.protocol);
		return;
	}
	const isCss = link.isCss || (link.kind === "asset" && getUrlExtension(url) === CSS_EXTENSION);
	found.links.push({ ...link, url, isCss });
}

/** Get what addresses are relative to. A frame can have a base that nothing can be relative to. */
function getBase(base: string, pageUrl: string): string {
	return parseHttpUrl(base) ? base : pageUrl;
}

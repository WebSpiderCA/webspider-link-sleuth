import type { RewriteContext, RewriteResult } from "../types/mirror";
import type { HtmlTag } from "./htmlTags";
import type { TextEdit } from "./textEdits";

import { isUtf8Label, setContentTypeCharset, setXmlCharset } from "./charset";
import { replaceCssLinks } from "./css";
import { escapeHtml } from "./escape";
import { trimHtmlSpace } from "./htmlSpace";
import { readTags } from "./htmlTags";
import { getFileBase, getFullAddress, getNewAddress } from "./linkTarget";
import { findRefreshLink } from "./metaRefresh";
import { findSrcsetLinks } from "./srcset";
import { applyEdits } from "./textEdits";
import { getUrlKey, parseHttpUrl } from "./url";

/** The attributes that hold one address, by tag. */
const LINK_ATTRIBUTES: ReadonlyMap<string, readonly string[]> = new Map(
	Object.entries({
		a: ["href"],
		area: ["href"],
		link: ["href"],
		img: ["src", "longdesc"],
		// An old name for <img>.
		image: ["src"],
		script: ["src"],
		iframe: ["src", "longdesc"],
		frame: ["src", "longdesc"],
		source: ["src"],
		video: ["src", "poster"],
		audio: ["src"],
		track: ["src"],
		embed: ["src"],
		input: ["src"],
		object: ["data"],
		body: ["background"],
		table: ["background"],
		thead: ["background"],
		tbody: ["background"],
		tfoot: ["background"],
		tr: ["background"],
		td: ["background"],
		th: ["background"],
		blockquote: ["cite"],
		q: ["cite"],
		ins: ["cite"],
		del: ["cite"],
	}),
);
/** The same for every tag inside SVG and MathML. */
const FOREIGN_LINK_ATTRIBUTES: readonly string[] = ["href", "xlink:href"];
/** Where forms are sent. Only the site itself can answer them. */
const FORM_ATTRIBUTES: ReadonlyMap<string, string> = new Map([
	["form", "action"],
	["button", "formaction"],
	["input", "formaction"],
]);
/** The tags with links to follow. Only there does an empty address mean something: this page. */
const FOLLOWED_TAGS: ReadonlySet<string> = new Set(["a", "area"]);
/** The attributes with several addresses. */
const SRCSET_ATTRIBUTES: readonly string[] = ["srcset", "imagesrcset"];
/** SVG attributes that are CSS values, which can have a `url()` in them. The `<svg>` itself has them too. */
const SVG_STYLE_ATTRIBUTES: readonly string[] = [
	"fill",
	"stroke",
	"mask",
	"clip-path",
	"filter",
	"marker",
	"marker-start",
	"marker-mid",
	"marker-end",
	"cursor",
];

/**
 * Attributes that would stop a page from working from disk, or report a click to the site. Chrome refuses a file from
 * disk for a tag with `crossorigin`; these tags show online files without it too.
 */
const REMOVED_ATTRIBUTES: ReadonlyMap<string, string> = new Map([
	["img", "crossorigin"],
	["image", "crossorigin"],
	["video", "crossorigin"],
	["audio", "crossorigin"],
	["iframe", "csp"],
	["a", "ping"],
	["area", "ping"],
	// Its links are read first. Left in, the new paths would start from there.
	["base", "href"],
]);
/** The same for tags inside SVG. */
const FOREIGN_REMOVED_ATTRIBUTES: ReadonlyMap<string, string> = new Map([["image", "crossorigin"]]);
/** The tags that lose the attributes below when their file was saved. For an online file, they need them. */
const CHECKED_TAGS: ReadonlySet<string> = new Set(["link", "script"]);
/**
 * Chrome refuses a file from disk for a tag with `integrity` or `crossorigin`, even when the file is unchanged. Saved
 * scripts and styles are in UTF-8, whatever `charset` says.
 */
const CHECK_ATTRIBUTES: readonly string[] = ["integrity", "crossorigin", "charset"];

/** Makes a name no browser knows of an attribute that must not count. */
const DUPLICATE_SUFFIX = "-duplicate";

/** The `type`s of a `<style>` that browsers read as CSS. */
const CSS_TYPES: ReadonlySet<string> = new Set(["", "text/css"]);
const HTML_SPACES_PATTERN = /[\t\n\f\r ]+/;
const BYTE_ORDER_MARK = "\ufeff";
/** How many pages can be inside each other's `srcdoc`. Deeper ones stay as they are: no real page has them. */
const MAX_SRCDOC_DEPTH = 5;

/**
 * Rewrite a saved page so that it works from disk: links to saved files become relative, other links full addresses,
 * what would block the saved files is removed, and its character set labels say UTF-8. Nothing else changes.
 * @param html The page, decoded
 * @param context Where it came from, where it is saved, and what else was saved
 * @return The new page, to save with encodeText
 */
export function rewriteHtml(html: string, context: RewriteContext): RewriteResult {
	const page = html.startsWith(BYTE_ORDER_MARK) ? html.slice(BYTE_ORDER_MARK.length) : html;
	const rewriter = new HtmlRewriter(context);
	return { text: rewriter.rewritePage(setXmlCharset(page), getFileBase(context)), linkCount: rewriter.getLinkCount() };
}

/**
 * HtmlRewriter changes the links in one page, and in the pages inside its `srcdoc` attributes. It works on the text
 * between the positions `parse5` gives, so everything it doesn't change stays exactly as it was.
 */
class HtmlRewriter {
	private context: RewriteContext;
	private linkCount: number;

	/**
	 * Create a rewriter for one file.
	 * @param context The file, and what else was saved
	 */
	public constructor(context: RewriteContext) {
		this.context = context;
		this.linkCount = 0;
	}

	/** Get how many links were changed to lead to a saved file. */
	public getLinkCount(): number {
		return this.linkCount;
	}

	/**
	 * Rewrite a page.
	 * @param html The page
	 * @param fallbackBase What its links are relative to when it has no `<base>`
	 * @param depth How many `srcdoc`s it is inside of
	 * @return The new page
	 */
	public rewritePage(html: string, fallbackBase: URL, depth = 0): string {
		const tags = readTags(html);
		const base = getPageBase(tags, fallbackBase);
		return applyEdits(html, this.getEdits(html, tags, base, depth));
	}

	/**
	 * Work out what changes in a page, or in a `<noscript>`.
	 * @param html Its text
	 * @param tags Its tags
	 * @param base What its links are relative to
	 * @param depth How many `srcdoc`s it is inside of
	 * @return The changes, in no particular order. They don't overlap
	 */
	private getEdits(html: string, tags: readonly HtmlTag[], base: URL, depth: number): TextEdit[] {
		const edits: TextEdit[] = [];
		for (const tag of tags) {
			if (isContentPolicy(tag)) {
				edits.push({ start: tag.start, end: tag.end, text: "" });
				continue;
			}
			for (const [name, value] of this.getNewValues(tag, base, depth)) {
				for (const edit of getAttributeEdits(html, tag, name, value)) edits.push(edit);
			}
			if (tag.name === "style") edits.push(...this.getStyleEdits(html, tag, base));
			if (tag.name === "noscript" && !tag.isForeign) {
				// Not push(...edits): there can be more of them than a function can take arguments.
				for (const edit of this.getNoscriptEdits(html, tag, base, depth)) edits.push(edit);
			}
		}
		return edits;
	}

	/**
	 * Work out the attributes of a tag that change.
	 * @param tag The tag
	 * @param base What its links are relative to
	 * @param depth How many `srcdoc`s it is inside of
	 * @return The new value by name. Null removes the attribute
	 */
	private getNewValues(tag: HtmlTag, base: URL, depth: number): Map<string, string | null> {
		const values = new Map<string, string | null>();
		const setValue = (name: string, change: (value: string) => string | null): void => {
			const value = tag.attributes.get(name)?.value;
			if (value === undefined) return;
			const newValue = change(value);
			if (newValue !== null && newValue !== value) values.set(name, newValue);
		};
		const linkCountBefore = this.linkCount;

		// Inside SVG, a tag such as <video> only has the name of the HTML one.
		const linkNames = tag.isForeign ? FOREIGN_LINK_ATTRIBUTES : (LINK_ATTRIBUTES.get(tag.name) ?? []);
		for (const name of linkNames) setValue(name, (value) => this.getNewLink(tag, value, base));
		if (!tag.isForeign) {
			for (const name of SRCSET_ATTRIBUTES) setValue(name, (value) => this.rewriteSrcset(value, base));
		}
		if (CHECKED_TAGS.has(tag.name) && this.linkCount > linkCountBefore) {
			for (const name of CHECK_ATTRIBUTES) if (tag.attributes.has(name)) values.set(name, null);
		}

		setValue("style", (value) => this.rewriteStyle(value, base));
		if (tag.isForeign || tag.name === "svg") {
			for (const name of SVG_STYLE_ATTRIBUTES) setValue(name, (value) => this.rewriteStyle(value, base));
		}
		if (tag.name === "meta") this.setMetaValues(tag, base, setValue);
		if (!tag.isForeign) {
			this.setFormAddress(tag, base, depth, values);
			if (tag.name === "iframe" && depth < MAX_SRCDOC_DEPTH) {
				setValue("srcdoc", (value) => this.rewritePage(value, base, depth + 1));
			}
		}

		const removedName = (tag.isForeign ? FOREIGN_REMOVED_ATTRIBUTES : REMOVED_ATTRIBUTES).get(tag.name);
		if (removedName !== undefined && tag.attributes.has(removedName)) values.set(removedName, null);
		return values;
	}

	/**
	 * Send a form, or a button with an address of its own, to the site.
	 * @param tag Any HTML tag
	 * @param base What its address is relative to
	 * @param depth How many `srcdoc`s it is inside of
	 * @param values Gets the new address when there is one
	 */
	private setFormAddress(tag: HtmlTag, base: URL, depth: number, values: Map<string, string | null>): void {
		const name = FORM_ATTRIBUTES.get(tag.name);
		if (name === undefined) return;
		// A form without an address goes to its page, like one with an empty address. A button without one uses its form's.
		const raw = tag.attributes.get(name)?.value ?? (tag.name === "form" ? "" : undefined);
		if (raw === undefined) return;
		// That is the page's own address, whatever its <base> says. A srcdoc has none that a site can answer.
		const pageAddress = depth === 0 ? getFileBase(this.context).href : null;
		const address = trimHtmlSpace(raw) ? getFullAddress(raw, base) : pageAddress;
		if (address !== null) values.set(name, address);
	}

	/**
	 * Work out what a tag with one address must lead to.
	 * @param tag The tag
	 * @param raw The address as written
	 * @param base What it is relative to
	 * @return The new address, or null when it stays as it is
	 */
	private getNewLink(tag: HtmlTag, raw: string, base: URL): string | null {
		const written = trimHtmlSpace(raw);
		const isFollowed = FOLLOWED_TAGS.has(tag.name);
		if (!written && !isFollowed) return null;
		// In SVG, "#icon" is a part of this page whatever its <base> says.
		if (tag.isForeign && !isFollowed && written.startsWith("#")) return null;
		if (tag.name === "link" && getRelations(tag).includes("canonical")) return getFullAddress(raw, base);
		return this.getNewAddress(raw, base);
	}

	/** Get the new address of a link, or null when it stays as it is, and count it when it leads to a saved file. */
	private getNewAddress(raw: string, base: URL): string | null {
		const target = getNewAddress(raw, base, this.context);
		if (target?.isLocal) this.linkCount++;
		return target?.address ?? null;
	}

	/** Rewrite the links in a style sheet or a style attribute. */
	private rewriteStyle(css: string, base: URL): string {
		return replaceCssLinks(css, ({ url }) => this.getNewAddress(url, base));
	}

	/** Rewrite the addresses in a `srcset`. New ones have no white space, nor a comma at either end. */
	private rewriteSrcset(srcset: string, base: URL): string {
		const edits: TextEdit[] = [];
		for (const { url, start, end } of findSrcsetLinks(srcset)) {
			const text = this.getNewAddress(url, base);
			if (text !== null) edits.push({ start, end, text });
		}
		return applyEdits(srcset, edits);
	}

	/** Rewrite the address in the content of a `<meta http-equiv="refresh">`. */
	private rewriteRefresh(content: string, base: URL): string | null {
		const link = findRefreshLink(content);
		const address = link && this.getNewAddress(link.url, base);
		if (!link || address === null) return null;
		// The address can be in quotes there.
		return applyEdits(content, [{ start: link.start, end: link.end, text: address.replaceAll("'", "%27") }]);
	}

	/**
	 * Change a `<meta>`: its character set, or the address it sends the browser on to.
	 * @param tag The tag
	 * @param base What its link is relative to
	 * @param setValue Changes an attribute
	 */
	private setMetaValues(
		tag: HtmlTag,
		base: URL,
		setValue: (name: string, change: (value: string) => string | null) => void,
	): void {
		setValue("charset", (value) => (isUtf8Label(value) ? null : "utf-8"));
		const kind = getHttpEquiv(tag);
		if (kind === "content-type") setValue("content", setContentTypeCharset);
		if (kind === "refresh") setValue("content", (value) => this.rewriteRefresh(value, base));
	}

	/**
	 * Work out what changes in the text of a `<style>`.
	 * @param html The page
	 * @param tag The `<style>`
	 * @param base What its links are relative to
	 * @return No change, or one
	 */
	private getStyleEdits(html: string, tag: HtmlTag, base: URL): TextEdit[] {
		if (!CSS_TYPES.has((tag.attributes.get("type")?.value ?? "").toLowerCase())) return [];
		const css = tag.isForeign ? tag.text : html.slice(tag.end, tag.textEnd);
		const newCss = this.rewriteStyle(css, base);
		if (newCss === css) return [];
		// In SVG, unlike in HTML, the text of a <style> has character references.
		return [{ start: tag.end, end: tag.textEnd, text: tag.isForeign ? escapeHtml(newCss) : newCss }];
	}

	/**
	 * Work out what changes in a `<noscript>`. Only a browser without scripts sees tags in it, so it is read as one.
	 * @param html The page
	 * @param tag The `<noscript>`
	 * @param base What its links are relative to
	 * @param depth How many `srcdoc`s it is inside of
	 * @return The changes, with their places in the page
	 */
	private getNoscriptEdits(html: string, tag: HtmlTag, base: URL, depth: number): TextEdit[] {
		const text = html.slice(tag.end, tag.textEnd);
		return this.getEdits(text, readTags(text, false), base, depth).map((edit) => ({
			...edit,
			start: edit.start + tag.end,
			end: edit.end + tag.end,
		}));
	}
}

/**
 * Get what the links of a page are relative to.
 * @param tags The page's tags
 * @param fallbackBase The page's own address
 * @return The address in the first `<base>` that has one, or else the page's own. Like that one, it has no user name
 * and password
 */
function getPageBase(tags: readonly HtmlTag[], fallbackBase: URL): URL {
	const tag = tags.find(
		({ name, isForeign, isInTemplate, isInFrameset, attributes }) =>
			name === "base" && !isForeign && !isInTemplate && !isInFrameset && attributes.has("href"),
	);
	const base = parseHttpUrl(tag?.attributes.get("href")?.value ?? "", fallbackBase);
	return base ? new URL(getUrlKey(base)) : fallbackBase;
}

/** Get what a `<link>` is for, in lower case. */
function getRelations({ attributes }: HtmlTag): string[] {
	return (attributes.get("rel")?.value ?? "").toLowerCase().split(HTML_SPACES_PATTERN);
}

/** Get the `http-equiv` of a `<meta>` in lower case, or "". */
function getHttpEquiv({ attributes }: HtmlTag): string {
	return (attributes.get("http-equiv")?.value ?? "").toLowerCase();
}

/** Check whether a tag is a Content-Security-Policy. It allows files from the site, which the saved ones aren't. */
function isContentPolicy(tag: HtmlTag): boolean {
	return tag.name === "meta" && getHttpEquiv(tag) === "content-security-policy";
}

/**
 * Get the changes that give an attribute a new value, add it, or remove it.
 * @param html The page
 * @param tag The attribute's tag
 * @param name The attribute's name
 * @param value Its new value. Null removes it
 * @return The changes. The space before the attribute stays, so its neighbours can't grow together
 */
function getAttributeEdits(html: string, tag: HtmlTag, name: string, value: string | null): TextEdit[] {
	const attribute = tag.attributes.get(name);
	if (!attribute) {
		const nameEnd = tag.start + "<".length + tag.name.length;
		return value === null ? [] : [{ start: nameEnd, end: nameEnd, text: ` ${name}="${escapeHtml(value)}"` }];
	}
	const { start, end } = attribute;
	if (value !== null) {
		const writtenName = html.slice(start, start + name.length);
		return [{ start, end, text: `${writtenName}="${escapeHtml(value)}"` }];
	}
	// Browsers would now use a second attribute with this name, so that gets another one.
	const duplicates = tag.duplicateNameEnds
		.filter((nameEnd) => html.slice(nameEnd - name.length, nameEnd).toLowerCase() === name)
		.map((nameEnd) => ({ start: nameEnd, end: nameEnd, text: DUPLICATE_SUFFIX }));
	return [{ start, end, text: "" }, ...duplicates];
}

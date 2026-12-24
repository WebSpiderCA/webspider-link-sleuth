import type { ExtractedPage, PageLink, PageLinkKind, PageStyle, UnreadableFrame } from "../types/browser";
import type { Frame, Page } from "playwright-core";

import { waitWithTimeout } from "./cancel";
import { getErrorMessage } from "./errors";
import { trimHtmlSpace } from "./htmlSpace";
import { findRefreshLink } from "./metaRefresh";
import { isNoindex } from "./pageIndexing";
import { findSrcsetLinks } from "./srcset";
import { getUrlKey, parseHttpUrl } from "./url";

/** How long a frame may take. Another site's frame that hangs shouldn't hold up the page. */
const FRAME_TIMEOUT_MS = 5000;

/** Elements whose address is a page to visit, or a page shown inside this one. All others name files. */
const LINK_KINDS: ReadonlyMap<string, PageLinkKind> = new Map<string, PageLinkKind>([
	["a", "link"],
	["area", "link"],
	["meta-refresh", "link"],
	["iframe", "frame"],
	["frame", "frame"],
]);
/** What a `link` element's `rel` says about its address: a file the page uses, or nothing worth checking. */
const ASSET_RELS: ReadonlySet<string> = new Set([
	"stylesheet",
	"icon",
	"shortcut",
	"apple-touch-icon",
	"apple-touch-icon-precomposed",
	"apple-touch-startup-image",
	"mask-icon",
	"manifest",
	"preload",
	"modulepreload",
	"prefetch",
]);
const IGNORED_RELS: ReadonlySet<string> = new Set([
	"canonical",
	"dns-prefetch",
	"preconnect",
	"pingback",
	"webmention",
]);
/** The end of the labels whose value is a list of addresses. */
const SRCSET_SUFFIX = "srcset";
const REFRESH_TAG = "meta-refresh";

/** What Chrome shows in a frame that didn't load, or that its site doesn't let others show. */
const ERROR_PAGE_PREFIX = "chrome-error:";

/** An attribute with an address in it, as the page has it. */
type FoundAttribute = Pick<PageLink, "tag" | "text" | "rel"> & { value: string };

/** What one document holds. */
type DocumentContent = {
	title: string;
	/** Its address when it was read: its frame may have moved on since. */
	url: string;
	base: string;
	attributes: FoundAttribute[];
	styles: Array<Pick<PageStyle, "css" | "isAttribute">>;
	ids: string[];
	/** The `content` of each `<meta name="robots">`. */
	robots: string[];
	/** The `href` of the first `<link rel="canonical">`, or null. */
	canonical: string | null;
};

type PageReadOptions = {
	/** The longest wait for the page, in milliseconds. */
	timeoutMs: number;
	/** Cancels the crawl. */
	signal?: AbortSignal;
};

/**
 * Read what a loaded page holds: its links, styles and ids, with those in its frames and open shadow roots.
 * @param page A page that shows HTML
 * @param options The time limit, and what cancels the crawl
 * @return A promise that resolves to the content. It rejects when the page can't be read, so an empty result always means
 * an empty page
 */
export async function extractPage(page: Page, options: PageReadOptions): Promise<ExtractedPage> {
	const mainFrame = page.mainFrame();
	const childFrames = page.frames().filter((frame) => frame !== mainFrame);
	const frameOptions = { ...options, timeoutMs: Math.min(FRAME_TIMEOUT_MS, options.timeoutMs) };
	const [main, ...children] = await Promise.all([
		readFrame(mainFrame, options),
		...childFrames.map((frame) => readChildFrame(frame, frameOptions)),
	]);

	const canonicalUrl = main.canonical === null ? null : parseHttpUrl(main.canonical, main.base);
	const content: ExtractedPage = {
		url: main.url,
		title: main.title,
		isNoindex: main.robots.some(isNoindex),
		canonicalUrl: canonicalUrl && getUrlKey(canonicalUrl),
		baseUrl: main.base,
		links: getLinks(main),
		styles: getStyles(main),
		ids: new Set(main.ids),
		unreadableFrames: [],
	};
	for (const child of children) {
		if (child === null) continue;
		if ("error" in child) {
			content.unreadableFrames.push(child);
			continue;
		}
		content.links.push(...getLinks(child));
		content.styles.push(...getStyles(child));
	}
	return content;
}

/**
 * Read the document in a frame.
 * @param frame The frame
 * @param options The time limit, and what cancels the crawl
 * @return A promise that resolves to what the document holds
 */
async function readFrame(frame: Frame, { timeoutMs, signal }: PageReadOptions): Promise<DocumentContent> {
	const content = await waitWithTimeout(
		frame.evaluate(readDocumentInPage),
		timeoutMs,
		"The page is too busy for its links to be read.",
		signal,
	);
	// The page's own scripts can change what functions in it give back.
	if (!Array.isArray(content?.attributes)) throw new Error("The page's links couldn't be read.");
	return content;
}

/**
 * Read the document in a frame inside the page, where a failure isn't the page's.
 * @param frame The frame
 * @param options The time limit, and what cancels the crawl
 * @return A promise that resolves to what the document holds, to the error when it can't be read, or to null when the
 * page has removed the frame. It rejects only when the crawl is cancelled
 */
async function readChildFrame(
	frame: Frame,
	options: PageReadOptions,
): Promise<DocumentContent | UnreadableFrame | null> {
	const url = frame.url();
	if (url.startsWith(ERROR_PAGE_PREFIX)) {
		return { url, error: "The frame didn't load, or its site doesn't let other pages show it." };
	}
	try {
		return await readFrame(frame, options);
	} catch (err) {
		options.signal?.throwIfAborted();
		return frame.isDetached() ? null : { url, error: getErrorMessage(err) };
	}
}

/**
 * Work out a document's links from its attributes.
 * @param content What the document holds
 * @return The links
 */
function getLinks({ attributes, base, url: frameUrl }: DocumentContent): PageLink[] {
	return attributes.flatMap(({ value, tag, text, rel }) => {
		const kind = findLinkKind(tag, rel);
		if (!kind) return [];
		return getAddresses(tag, value)
			.filter((raw) => raw && !(kind === "asset" && raw.startsWith("#")))
			.map((raw) => ({ raw, kind, tag, text, rel, base, frameUrl }));
	});
}

/**
 * Get the addresses in an attribute.
 * @param tag The attribute's label
 * @param value Its value
 * @return The addresses, which can be empty texts
 */
function getAddresses(tag: string, value: string): string[] {
	if (tag.endsWith(SRCSET_SUFFIX)) return findSrcsetLinks(value).map((link) => link.url);
	if (tag === REFRESH_TAG) return [findRefreshLink(value)?.url ?? ""];
	return [trimHtmlSpace(value)];
}

/**
 * Find what kind of link an attribute is.
 * @param tag The attribute's label
 * @param rel The `rel` of a `link` element
 * @return The kind, or null for an address that isn't worth checking
 */
function findLinkKind(tag: string, rel: string): PageLinkKind | null {
	if (!tag.startsWith("link")) return LINK_KINDS.get(tag) ?? "asset";
	const names = rel.split(" ");
	if (names.some((name) => IGNORED_RELS.has(name))) return null;
	return names.some((name) => ASSET_RELS.has(name)) ? "asset" : "link";
}

/** Add to a document's styles where they are. */
function getStyles({ styles, base, url: frameUrl }: DocumentContent): PageStyle[] {
	return styles.map((style) => ({ ...style, base, frameUrl }));
}

/**
 * Collect the attributes with addresses, the styles, the ids, the rules for robots and the canonical address of the
 * document it runs in.
 *
 * Playwright sends this function to the page as text, so it must stand alone: no imports, and no names declared outside
 * it, constants included. What it finds is worked out in the functions above.
 * @return What the document holds
 */
function readDocumentInPage(): DocumentContent {
	/** The longest link text to keep. */
	const MAX_TEXT_LENGTH = 200;
	const XLINK_HREF = "xlink:href";
	/** Attributes with an address in them, and the elements that have them. */
	const ADDRESS_ATTRIBUTES: Array<[string, string]> = [
		["href", "a, area, link, use, image, feImage"],
		["src", `script, img, source, video, audio, track, embed, iframe, frame, input[type="image" i]`],
		["srcset", "img, source"],
		["imagesrcset", "link"],
		["poster", "video"],
		["data", "object"],
		["background", "body, table, thead, tbody, tfoot, tr, td, th"],
		["content", `meta[http-equiv="refresh" i]`],
	];
	/** Attributes that aren't an element's main address: the label names them too. */
	const LABELLED_ATTRIBUTES = ["srcset", "imagesrcset", "poster"];

	const getLabel = (element: Element, attribute: string): string => {
		if (attribute === "content") return "meta-refresh";
		if (attribute === "background") return "background";
		return LABELLED_ATTRIBUTES.includes(attribute) ? `${element.localName}:${attribute}` : element.localName;
	};
	const getText = (element: Element): string => {
		const candidates = [
			element.textContent,
			element.querySelector("img[alt]")?.getAttribute("alt"),
			element.getAttribute("title"),
		];
		const texts = candidates.map((candidate) => (candidate ?? "").replace(/\s+/g, " ").trim());
		// Cutting an emoji in two would leave half a character.
		return (texts.find(Boolean) ?? "").slice(0, MAX_TEXT_LENGTH).replace(/[\ud800-\udbff]$/, "");
	};

	// The list grows while it is read: a shadow root can hold elements with their own.
	const roots: Array<Document | ShadowRoot> = [document];
	for (const root of roots) {
		for (const element of root.querySelectorAll("*")) {
			if (element.shadowRoot) roots.push(element.shadowRoot);
		}
	}

	const attributes: FoundAttribute[] = [];
	const styles: DocumentContent["styles"] = [];
	for (const root of roots) {
		for (const [attribute, selector] of ADDRESS_ATTRIBUTES) {
			for (const element of root.querySelectorAll(selector)) {
				const isSvgLink = attribute === "href" && element.namespaceURI?.endsWith("/svg");
				const value = element.getAttribute(attribute) ?? (isSvgLink ? element.getAttribute(XLINK_HREF) : null);
				if (value === null) continue;
				const tag = getLabel(element, attribute);
				const isLink = element.localName === "link";
				const rel = isLink ? (element.getAttribute("rel") ?? "").toLowerCase().replace(/\s+/g, " ").trim() : "";
				const hasText = tag === "a" || tag === "area";
				attributes.push({ value, tag, text: hasText ? getText(element) : rel, rel });
			}
		}
		for (const element of root.querySelectorAll("style")) {
			styles.push({ css: element.textContent ?? "", isAttribute: false });
		}
		for (const element of root.querySelectorAll("[style]")) {
			styles.push({ css: element.getAttribute("style") ?? "", isAttribute: true });
		}
	}

	// Attributes, not properties: in a form with a field named "id", `form.id` is that field.
	const getValues = (attribute: string, selector: string): string[] =>
		[...document.querySelectorAll(selector)].map((element) => element.getAttribute(attribute) ?? "");
	return {
		// In the same way, `document.title` can be an element with that name.
		title: typeof document.title === "string" ? document.title : "",
		// Not `document.URL`, which can be an element too.
		url: location.href,
		base: document.documentElement?.baseURI ?? document.URL,
		attributes,
		styles: styles.filter((style) => style.css.trim()),
		ids: [...getValues("id", "[id]"), ...getValues("name", "a[name]")].filter(Boolean),
		robots: getValues("content", `meta[name="robots" i]`),
		canonical: document.querySelector(`link[rel~="canonical" i][href]`)?.getAttribute("href") ?? null,
	};
}

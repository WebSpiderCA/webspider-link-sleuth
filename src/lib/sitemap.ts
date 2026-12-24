import type { SitemapEntry, UrlRecord } from "../types/report";

import { escapeXml } from "./escape";
import { parseHttpUrl } from "./url";

/** The most one sitemap file may hold, by sitemaps.org. 50 MB counts 1,048,576 bytes a megabyte there. */
type SitemapLimits = { urls: number; bytes: number };
const SITEMAP_LIMITS: SitemapLimits = { urls: 50_000, bytes: 50 * 1024 * 1024 };
/** sitemaps.org: an address must be shorter than this. */
const MAX_ADDRESS_LENGTH = 2048;

/** What a page in the sitemap answers: this status, and one of these types. */
const HTTP_OK = 200;
const HTML_TYPES: ReadonlySet<string> = new Set(["text/html", "application/xhtml+xml"]);

/** The name of the first site's sitemap, without its extension. Other names start with it too. */
const BASE_NAME = "sitemap";
const EXTENSION = ".xml";
/** What a file name keeps of a host name. The rest, such as the brackets of an IPv6 address, becomes "_". */
const UNSAFE_NAME_PATTERN = /[^a-z0-9.-]/g;
/** The longest part of a host name in a file name. File names can have 255 characters. */
const MAX_HOST_LENGTH = 100;

const XML_START = '<?xml version="1.0" encoding="UTF-8"?>\n';
const XML_NAMESPACE = 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"';
const PARTIAL_COMMENT = "<!-- Not complete: the check that made this file didn't cover the whole site. -->\n";

/** A file of the sitemap. Its content can be read once. */
export type SitemapFile = { name: string; content: Iterable<string> };

/**
 * Check whether an address belongs in the site's sitemap: a page of the site, at its own address, that search engines
 * may show. An address that isn't a web address has no place in one, whatever the check says about it.
 * @param record The address's record
 * @return True when it belongs there
 */
export function isSitemapUrl(record: UrlRecord): boolean {
	return (
		record.kind === "page" &&
		record.status === "ok" &&
		record.httpStatus === HTTP_OK &&
		HTML_TYPES.has(record.contentType) &&
		!record.noindex &&
		(record.canonicalUrl === null || record.canonicalUrl === record.url) &&
		record.url.length < MAX_ADDRESS_LENGTH &&
		parseHttpUrl(record.url) !== null
	);
}

/**
 * Write the sitemap: one file for each site (scheme, host and port), since a file may not name another site's pages. A
 * site with too many pages for one file gets several, and an index of them under the file's usual name.
 * @param pages The pages, in the order to write them
 * @param startUrls The addresses the check started from. The first one's site gets `sitemap.xml`
 * @param isPartial Whether to say in the files that pages may be missing
 * @param limits The most one file may hold
 * @return The files, `sitemap.xml` first. There is always one, without pages when there are none
 */
export function renderSitemaps(
	pages: readonly SitemapEntry[],
	startUrls: readonly string[],
	isPartial: boolean,
	limits: SitemapLimits = SITEMAP_LIMITS,
): SitemapFile[] {
	const start = XML_START + (isPartial ? PARTIAL_COMMENT : "");
	const sites = groupBySite(pages);
	const mainOrigin = findMainOrigin([...sites.keys()], startUrls);
	const mainSite = mainOrigin === null ? [] : (sites.get(mainOrigin) ?? []);
	const usedNames = new Set<string>();
	const files = renderSite(BASE_NAME, mainOrigin ?? "", mainSite, start, limits, usedNames);
	for (const [origin, addresses] of sites) {
		if (origin === mainOrigin) continue;
		files.push(...renderSite(getSiteName(origin), origin, addresses, start, limits, usedNames));
	}
	return files;
}

/**
 * Sort pages by site.
 * @param pages The pages
 * @return The addresses of each site's pages, by the site's origin
 */
function groupBySite(pages: readonly SitemapEntry[]): Map<string, string[]> {
	const sites = new Map<string, string[]>();
	for (const { url } of pages) {
		const origin = parseHttpUrl(url)?.origin;
		if (!origin) continue;
		const addresses = sites.get(origin);
		if (addresses) addresses.push(url);
		else sites.set(origin, [url]);
	}
	return sites;
}

/**
 * Find the site that `sitemap.xml` is for: a start address's, or else one with a start address's host, since a site often
 * sends http on to https.
 * @param origins The sites that have pages
 * @param startUrls The start addresses
 * @return The site's origin, the first one when no start address fits, or null when there are no sites
 */
function findMainOrigin(origins: readonly string[], startUrls: readonly string[]): string | null {
	const starts = startUrls.map((url) => parseHttpUrl(url)).filter((url): url is URL => url !== null);
	for (const start of starts) {
		const found =
			origins.find((origin) => origin === start.origin) ??
			origins.find((origin) => new URL(origin).hostname === start.hostname);
		if (found) return found;
	}
	return origins[0] ?? null;
}

/**
 * Make a file name for another site's sitemap.
 * @param origin The site
 * @return The name without its extension, such as "sitemap-docs.example.com". Another site can have the same name
 */
function getSiteName(origin: string): string {
	return `${BASE_NAME}-${new URL(origin).host.replace(UNSAFE_NAME_PATTERN, "_").slice(0, MAX_HOST_LENGTH)}`;
}

/**
 * Give a file a name that no other file has. Two files can want the same name when a host is on http and https, when
 * hosts differ only in what a file name can't keep, and when a host looks like a part of another site's sitemap:
 * "example.com-1" is also the first part of "example.com".
 * @param wantedName The name to give, without its extension
 * @param usedNames The names already given. The new one is added
 * @return The name, or one with a number behind it
 */
function takeName(wantedName: string, usedNames: Set<string>): string {
	let name = wantedName;
	for (let i = 2; usedNames.has(name); i++) name = `${wantedName}_${i}`;
	usedNames.add(name);
	return name;
}

/**
 * Write one site's sitemap.
 * @param wantedName The file name it should have, without its extension
 * @param origin The site
 * @param addresses The addresses of its pages
 * @param start What each file starts with
 * @param limits The most one file may hold
 * @param usedNames The names already given. The new ones are added
 * @return One file, or an index and its files
 */
function renderSite(
	wantedName: string,
	origin: string,
	addresses: readonly string[],
	start: string,
	limits: SitemapLimits,
	usedNames: Set<string>,
): SitemapFile[] {
	const name = takeName(wantedName, usedNames);
	const items = addresses.map((address) => `<url><loc>${escapeXml(address)}</loc></url>\n`);
	const parts = splitItems(items, limits, renderList("urlset", [], start));
	if (parts.length <= 1) return [{ name: name + EXTENSION, content: renderList("urlset", items, start) }];

	const partNames = parts.map((_part, i) => takeName(`${name}-${i + 1}`, usedNames) + EXTENSION);
	// An index needs whole addresses, and the usual place for a sitemap is the top of its site.
	const indexItems = partNames.map((part) => `<sitemap><loc>${escapeXml(`${origin}/${part}`)}</loc></sitemap>\n`);
	return [
		{ name: name + EXTENSION, content: renderList("sitemapindex", indexItems, start) },
		...parts.map((part, i) => ({ name: partNames[i], content: renderList("urlset", part, start) })),
	];
}

/**
 * Divide the items over as few files as the limits allow.
 * @param items The items, each its XML
 * @param limits The most one file may hold
 * @param emptyFile A file without items, whose size counts too
 * @return The items of each file
 */
function splitItems(items: readonly string[], limits: SitemapLimits, emptyFile: Iterable<string>): string[][] {
	const emptySize = Buffer.byteLength([...emptyFile].join(""));
	const parts: string[][] = [];
	let size = Infinity;
	for (const item of items) {
		const itemSize = Buffer.byteLength(item);
		if (size + itemSize > limits.bytes || parts[parts.length - 1].length >= limits.urls) {
			parts.push([]);
			size = emptySize;
		}
		parts[parts.length - 1].push(item);
		size += itemSize;
	}
	return parts;
}

/**
 * Write one XML file.
 * @param element Its outer element: `urlset` or `sitemapindex`
 * @param items The items in it, each its XML
 * @param start What the file starts with
 * @return The file, in pieces
 */
function* renderList(element: string, items: readonly string[], start: string): Generator<string> {
	yield `${start}<${element} ${XML_NAMESPACE}>\n`;
	yield* items;
	yield `</${element}>\n`;
}

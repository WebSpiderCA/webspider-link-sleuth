/** The schemes this tool requests. */
const WEB_PROTOCOLS: ReadonlySet<string> = new Set(["http:", "https:"]);
/** The schemes a report may link to. Others, such as `javascript:`, could run code from the crawled site. */
const SAFE_HREF_PROTOCOLS: ReadonlySet<string> = new Set([...WEB_PROTOCOLS, "mailto:"]);

/** What starts a link to some text on a page, such as `#:~:text=hello`. Browsers cut it off the fragment. */
const FRAGMENT_DIRECTIVE = ":~:";
/** The fragment that always means the top of the page, unless an element has that id. */
const TOP_FRAGMENT = "top";

/** Extensions of files that a browser wouldn't show as a page of the site. */
const ASSET_EXTENSIONS: ReadonlySet<string> = new Set(
	[
		// Styles, scripts and data.
		"css js mjs cjs map wasm json xml rss atom txt csv webmanifest ics vcf",
		// Images and fonts.
		"png apng jpg jpeg jfif gif webp svg ico bmp avif tif tiff woff woff2 ttf otf eot",
		// Video and sound.
		"mp4 m4v webm ogv mov avi mkv mpg mpeg wmv mp3 wav ogg opus flac m4a aac",
		// Documents.
		"pdf doc docx xls xlsx ppt pptx odt ods odp rtf epub",
		// Archives and programs.
		"zip gz tgz bz2 xz tar rar 7z exe msi dmg pkg deb rpm apk iso",
	].flatMap((extensions) => extensions.split(" ")),
);

/** A percent sign, in UTF-8. */
const PERCENT_BYTE = 0x25;
/** The two hex digits of a percent-encoded byte. */
const HEX_BYTE_PATTERN = /^[\da-f]{2}$/i;

/**
 * Read a web address the way a browser does.
 * @param raw The address as written, absolute or relative
 * @param base What a relative address is relative to. Without it, only absolute addresses are valid
 * @return The address, or null when it is invalid or its scheme isn't http or https
 */
export function parseHttpUrl(raw: string, base?: string | URL): URL | null {
	const url = parseUrl(raw, base);
	return url && WEB_PROTOCOLS.has(url.protocol) ? url : null;
}

/**
 * Get the text that identifies a page: its address without fragment, user name and password, or an empty query. Two
 * addresses with the same key are checked once.
 * @param url The address
 * @return The key. It is itself a valid address, and safe to show
 */
export function getUrlKey(url: URL): string {
	const page = removeCredentials(url);
	page.hash = "";
	// Setting an empty query also removes a lone "?".
	if (!page.search) page.search = "";
	return page.href;
}

/**
 * Check whether an address belongs to the site being crawled. The scheme and port don't matter.
 * @param url The address
 * @param startUrls The addresses the crawl started from
 * @param includeSubdomains Whether hosts below a start address's host count too
 * @return True when its host is, or with includeSubdomains is below, a start address's host
 */
export function isSameSite(url: URL, startUrls: readonly URL[], includeSubdomains: boolean): boolean {
	return startUrls.some(
		(start) => url.hostname === start.hostname || (includeSubdomains && url.hostname.endsWith(`.${start.hostname}`)),
	);
}

/**
 * Check the "no parent" rule: on a start address's host, only its folder and those below it are allowed.
 * @param url The address
 * @param startUrls The addresses the crawl started from
 * @return True when it is in the folder of a start address on its host, or when no start address is on its host
 */
export function isUnderStartFolder(url: URL, startUrls: readonly URL[]): boolean {
	const startsOnHost = startUrls.filter((start) => start.hostname === url.hostname);
	if (!startsOnHost.length) return true;
	return startsOnHost.some((start) => {
		const folder = start.pathname.slice(0, start.pathname.lastIndexOf("/") + 1);
		return url.pathname.startsWith(folder);
	});
}

/**
 * Get the file extension in an address.
 * @param url The address
 * @return The extension in lower case, without its dot, or "" when there is none. ".htaccess" has none
 */
export function getUrlExtension(url: URL): string {
	const fileName = url.pathname.slice(url.pathname.lastIndexOf("/") + 1);
	const dotIndex = fileName.lastIndexOf(".");
	return dotIndex > 0 ? fileName.slice(dotIndex + 1).toLowerCase() : "";
}

/**
 * Check whether an address looks like a file, such as an image or a PDF, rather than a page to open.
 * @param url The address
 * @return True when its extension is a known file type
 */
export function isAssetUrl(url: URL): boolean {
	return ASSET_EXTENSIONS.has(getUrlExtension(url));
}

/**
 * Decode the fragment of an address as a browser does. Bytes that aren't valid UTF-8 become U+FFFD.
 * @param url The address
 * @return The fragment without its "#", or "" when there is none
 */
export function decodeFragment(url: URL): string {
	return decodePercent(getFragment(url));
}

/**
 * Check whether the fragment of an address leads somewhere on its page, by the HTML standard's rules.
 * @param url The address
 * @param targets The page's element ids and anchor names
 * @return True when there is no fragment, it names one of the targets, or it means the top of the page
 */
export function hasFragmentTarget(url: URL, targets: ReadonlySet<string>): boolean {
	const fragment = getFragment(url);
	if (!fragment || targets.has(fragment)) return true;
	const decoded = decodePercent(fragment);
	return targets.has(decoded) || decoded.toLowerCase() === TOP_FRAGMENT;
}

/**
 * Get an address that is safe to use as a link in a report. The result still needs escaping for HTML.
 * @param raw An absolute address from a crawled page
 * @return The address without user name and password, or null when it is invalid or not http, https or mailto
 */
export function getSafeHref(raw: string): string | null {
	const url = parseUrl(raw);
	return url && SAFE_HREF_PROTOCOLS.has(url.protocol) ? removeCredentials(url).href : null;
}

/**
 * Parse an address of any scheme.
 * @param raw The address as written
 * @param base What a relative address is relative to
 * @return The address, or null when it is invalid
 */
function parseUrl(raw: string, base?: string | URL): URL | null {
	try {
		return new URL(raw, base);
	} catch {
		// URL throws on every invalid address: that is an answer here, not a failure.
		return null;
	}
}

/**
 * Copy an address without its user name and password.
 * @param url The address, which stays as it is
 * @return The copy
 */
function removeCredentials(url: URL): URL {
	const copy = new URL(url);
	copy.username = "";
	copy.password = "";
	return copy;
}

/**
 * Get the fragment as written, without the part that links to some text.
 * @param url The address
 * @return The fragment without its "#", still percent-encoded
 */
function getFragment(url: URL): string {
	return url.hash.slice(1).split(FRAGMENT_DIRECTIVE, 1)[0];
}

/**
 * Decode percent-encoded UTF-8. Unlike decodeURIComponent it never throws, and one bad escape doesn't spoil the rest.
 * @param text The text to decode
 * @return The decoded text
 */
export function decodePercent(text: string): string {
	if (!text.includes("%")) return text;
	const encoded = new TextEncoder().encode(text);
	const decoded: number[] = [];
	for (let i = 0; i < encoded.length; i++) {
		const hex = encoded[i] === PERCENT_BYTE ? String.fromCharCode(...encoded.subarray(i + 1, i + 3)) : "";
		if (HEX_BYTE_PATTERN.test(hex)) {
			decoded.push(parseInt(hex, 16));
			i += hex.length;
		} else {
			decoded.push(encoded[i]);
		}
	}
	return new TextDecoder("utf-8", { ignoreBOM: true }).decode(Uint8Array.from(decoded));
}

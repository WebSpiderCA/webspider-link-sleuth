import { trimHtmlSpace } from "./htmlSpace";

/** The address in a refresh. */
type RefreshLink = {
	url: string;
	/** Where the address starts, without a quote before it. */
	start: number;
	/** Where the text after it starts. */
	end: number;
};

/**
 * What comes before the address: the seconds, a separator, and "url=" or not, as in `5; url=` or `0,`. The seconds need
 * at least a digit or a dot.
 */
const REFRESH_START_PATTERN =
	/^[\t\n\f\r ]*(?:\d+[\d.]*|\.[\d.]*)(?:[\t\n\f\r ]*[;,]|[\t\n\f\r ])[\t\n\f\r ]*(?:url[\t\n\f\r ]*=[\t\n\f\r ]*)?/i;

/**
 * Find the address in the `content` of a `<meta http-equiv="refresh">`, by the HTML standard's rules ("shared
 * declarative refresh steps").
 * @param content The attribute's value, such as `5; url=/next`
 * @return The address, or null when the page only reloads itself or the browser can't read the value
 */
export function findRefreshLink(content: string): RefreshLink | null {
	let start = REFRESH_START_PATTERN.exec(content)?.[0].length ?? content.length;
	const quote = content[start];
	const isQuoted = quote === '"' || quote === "'";
	if (isQuoted) start++;
	const closingIndex = isQuoted ? content.indexOf(quote, start) : -1;
	const text = content.slice(start, closingIndex === -1 ? undefined : closingIndex);
	const url = trimHtmlSpace(text);
	if (!url) return null;
	start += text.indexOf(url);
	return { url, start, end: start + url.length };
}

import type { RewriteContext } from "../types/mirror";

import { trimHtmlSpace } from "./htmlSpace";
import { getRelativeAddress } from "./localPaths";
import { getUrlKey, parseHttpUrl } from "./url";

/** What a link becomes. */
type NewAddress = {
	address: string;
	/** Whether it leads to a saved file. */
	isLocal: boolean;
};

/**
 * Get the address that a file's relative links start from.
 * @param context The file
 * @return The address, without the user name and password the crawl may have used: they mustn't end up in a saved link
 */
export function getFileBase({ url }: RewriteContext): URL {
	return new URL(getUrlKey(new URL(url)));
}

/**
 * Work out what a link in a saved file must become.
 * @param raw The link as written, with any character references or escapes decoded
 * @param base What it is relative to
 * @param context The file it is in
 * @return A relative address when its target was saved, otherwise a full one. Null when the link can stay as it is: it
 * leads to this file already, it is a full address, or it isn't a web address
 */
export function getNewAddress(raw: string, base: URL, context: RewriteContext): NewAddress | null {
	const target = parseHttpUrl(raw, base);
	if (!target) return null;
	const localPath = context.savedPaths.get(getUrlKey(target));
	if (localPath === undefined) {
		const address = getFullAddress(raw, base);
		return address === null ? null : { address, isLocal: false };
	}
	if (localPath === context.localPath) {
		// "" and "#…" mean this file wherever it is. A lone "#" must stay: scripts count on it not loading anything.
		const written = trimHtmlSpace(raw);
		if (!written || written.startsWith("#")) return null;
		if (target.hash) return { address: target.hash, isLocal: true };
	}
	return { address: getRelativeAddress(context.localPath, localPath) + target.hash, isLocal: true };
}

/**
 * Get the full address of a link that must go to the site itself.
 * @param raw The link as written
 * @param base What it is relative to
 * @return The address, or null when the link can stay as it is: it is a full one already, or it isn't a web address
 */
export function getFullAddress(raw: string, base: URL): string | null {
	const target = parseHttpUrl(raw, base);
	return target && parseHttpUrl(raw)?.href !== target.href ? target.href : null;
}

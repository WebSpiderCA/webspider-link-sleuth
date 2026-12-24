import type { RewriteContext, RewriteResult } from "../types/mirror";

import { setCssCharset } from "./charset";
import { replaceCssLinks } from "./css";
import { getFileBase, getNewAddress } from "./linkTarget";

/**
 * Rewrite a saved style sheet so that it works from disk: links to saved files become relative, other links full
 * addresses, and `@charset` says UTF-8.
 * @param css The style sheet, decoded
 * @param context Where it came from, where it is saved, and what else was saved
 * @return The new style sheet, to save with encodeText
 */
export function rewriteCss(css: string, context: RewriteContext): RewriteResult {
	const base = getFileBase(context);
	let linkCount = 0;
	const text = replaceCssLinks(setCssCharset(css), ({ url }) => {
		const target = getNewAddress(url, base, context);
		if (target?.isLocal) linkCount++;
		return target?.address ?? null;
	});
	return { text, linkCount };
}

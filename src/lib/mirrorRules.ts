import type { MirrorOptions, MirrorSkipReason } from "../types/mirror";
import type { CrawlScope } from "./crawlScope";

import { getUrlExtension, isUnderStartFolder } from "./url";

/** How a page has an address: as a page or file to go to, or as a file it uses itself. */
export type AddressUse = "linked" | "used";

/** Why an address was left out, for people to read. */
const SKIP_TEXTS: Readonly<Record<MirrorSkipReason, string>> = {
	"robots.txt": "Not allowed by robots.txt",
	"robots-unreachable": "The site's robots.txt can't be read",
	excluded: "Left out by a filter",
	external: "On another site",
	"file-type": "Left out by its file type",
	"no-parent": "Outside the start folder",
	depth: "Too many clicks from the start",
	"max-urls": "Past the limit on addresses",
	"max-size": "Past the limit on a file's size",
	"max-total-size": "Past the limit on the mirror's size",
	stopped: "The mirror ended before it was saved",
};

type RuleOptions = Pick<MirrorOptions, "noParent" | "spanHosts" | "accept" | "reject">;

/**
 * MirrorRules knows which addresses a mirror takes. What a page only links to must be the site's own; what it uses can
 * be anywhere.
 */
export class MirrorRules {
	private scope: CrawlScope;
	private options: RuleOptions;
	private accept: ReadonlySet<string>;
	private reject: ReadonlySet<string>;
	/** The addresses whose folders `--no-parent` keeps to: the start addresses, and where they led. */
	private startUrls: URL[];

	/**
	 * Create the rules for one mirror.
	 * @param scope Where the crawl starts, and what belongs to the site
	 * @param options The mirror's settings
	 */
	public constructor(scope: CrawlScope, options: RuleOptions) {
		this.scope = scope;
		this.options = options;
		this.accept = parseExtensions(options.accept);
		this.reject = parseExtensions(options.reject);
		this.startUrls = scope.getStartUrls();
	}

	/**
	 * Say why an address isn't taken.
	 * @param url The address
	 * @param use How a page has it
	 * @return The reason, or null when it is taken
	 */
	public getSkipReason(url: URL, use: AddressUse): MirrorSkipReason | null {
		if (this.scope.isStart(url)) return null;
		if (use === "linked" && !this.options.spanHosts && !this.scope.isOwnUrl(url)) return "external";
		if (this.scope.isExcluded(url)) return "excluded";
		const extension = getUrlExtension(url);
		if (extension && this.reject.has(extension)) return "file-type";
		if (extension && this.accept.size > 0 && !this.accept.has(extension)) return "file-type";
		if (use === "linked" && this.options.noParent && !isUnderStartFolder(url, this.startUrls)) return "no-parent";
		return null;
	}

	/**
	 * Take over where a start address led.
	 * @param startUrl The start address
	 * @param finalUrl Where it led
	 * @return True when that may be saved: it belongs to the site, or other sites are taken too
	 */
	public followStart(startUrl: URL, finalUrl: URL): boolean {
		if (!this.scope.followStart(startUrl, finalUrl) && !this.options.spanHosts) return false;
		this.startUrls.push(finalUrl);
		return true;
	}
}

/**
 * Say why an address was left out.
 * @param reason The reason
 * @return A few words for people to read
 */
export function describeSkipReason(reason: MirrorSkipReason): string {
	return SKIP_TEXTS[reason];
}

/**
 * Read a list of extensions.
 * @param extensions The extensions, with or without a dot
 * @return The same in lower case and without dots
 */
function parseExtensions(extensions: readonly string[]): ReadonlySet<string> {
	return new Set(extensions.map((extension) => extension.trim().replace(/^\./, "").toLowerCase()).filter(Boolean));
}

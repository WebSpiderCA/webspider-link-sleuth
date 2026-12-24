import type { CrawlOptions } from "./crawl";
import type { SkipReason, StopReason } from "./report";

/** The settings of a mirror, checked for their types and ranges already. */
export type MirrorOptions = CrawlOptions & {
	/** The folder for the copy. */
	outputDir: string;
	/** Take only pages in the folders of the start addresses, and below them. */
	noParent: boolean;
	/** Take pages of other sites too. */
	spanHosts: boolean;
	/** Extensions without a dot. When there are any, only files with one of them, or without an extension, are taken. */
	accept: readonly string[];
	/** Extensions of files to leave out. */
	reject: readonly string[];
	/** Make the links lead to the saved files. */
	convertLinks: boolean;
	/** Give each host a folder of its own. */
	hostFolders: boolean;
	/** Leave files alone that are in the folder already, whoever made them. */
	skipExisting: boolean;
	/** The largest file to save. */
	maxFileBytes: number;
	/** The most to save in all. */
	maxTotalBytes: number;
};

/**
 * Why an address wasn't saved, besides the reasons a link check has. "stopped": the mirror ended before the file was in
 * its place.
 */
export type MirrorSkipReason =
	SkipReason | "file-type" | "no-parent" | "depth" | "max-urls" | "max-size" | "max-total-size" | "stopped";

/** A saved file. */
export type MirrorEntry = {
	/** The address it came from, as its key. */
	url: string;
	/** The addresses that led there by redirects. Links to them lead to the file too. */
	redirectedFrom: string[];
	/** Where it is in the folder, with "/" between names. */
	relPath: string;
	kind: "page" | "asset";
	/** Such as "text/html". Empty when it is unknown. */
	contentType: string;
	/** The answer's HTTP status. */
	status: number;
	/** The file's size on the disk, in bytes. */
	size: number;
	/** The file's SHA-256 in hex. Null when it isn't ours: `--skip-existing` kept a file somebody else made. */
	hash: string | null;
	/** Clicks from a start address to the page, or to the first page that uses the file. */
	depth: number;
	/** The page's title. Empty for other files. */
	title: string;
	/** What a person should know about the file, such as that it isn't the page as Chrome shows it. */
	note?: string;
};

/** An address that couldn't be saved. */
export type MirrorError = {
	url: string;
	/** Where it led, when that is another address. */
	finalUrl?: string;
	/** "blocked": the site turned the tool away. */
	result: "failed" | "blocked";
	/** The answer's HTTP status, or null when there was no answer. */
	status: number | null;
	error: string;
};

/** An address that a rule or a limit left out. */
export type MirrorSkipped = { url: string; reason: MirrorSkipReason; detail?: string };

/** A file of an earlier mirror in the folder that this one didn't save again. */
export type OldMirrorFile = { relPath: string; hash: string };

/** The settings that change what is saved. No header or cookie values, no user agent and no paths. */
export type MirrorManifestOptions = Omit<
	MirrorOptions,
	"startUrls" | "browser" | "hasWindow" | "userAgent" | "headers" | "cookies" | "profileDir" | "outputDir"
> & {
	/** Its name, never its path. */
	browser: string;
	headed: boolean;
};

export type MirrorSummary = {
	pages: number;
	assets: number;
	/** The size of all saved files. */
	bytes: number;
	errors: number;
	blocked: number;
	skipped: number;
	/** Files with a link that leads to another saved file, and how many such links there are. */
	rewrittenFiles: number;
	rewrittenLinks: number;
	/** Whether something was left out because of `--max-urls` or `--max-total-size`. */
	truncated: boolean;
};

/** What `mirror.json` holds. */
export type MirrorManifest = {
	tool: "webspider";
	version: string;
	mode: "mirror";
	/** "unfinished": the mirror is still being made, or it ended early. */
	state: "finished" | "unfinished";
	/** Null when the mirror ran to its end, or still runs. */
	stopReason: StopReason | null;
	/** What went wrong, when the reason is "failed". */
	stopError: string | null;
	/** Without user names and passwords. */
	startUrls: string[];
	/** ISO 8601 times in UTC. */
	startedAt: string;
	/** Null while it runs. */
	finishedAt: string | null;
	durationMs: number;
	options: MirrorManifestOptions;
	summary: MirrorSummary;
	/** Pages first, each group by address. */
	entries: MirrorEntry[];
	errors: MirrorError[];
	skipped: MirrorSkipped[];
	/** Whether there are more skipped addresses than are listed. */
	hasMoreSkipped: boolean;
	oldFiles: OldMirrorFile[];
};

/** What a mirror gives when it is done. */
export type MirrorOutcome = {
	manifest: MirrorManifest;
	/** The full path of `mirror.json`. */
	manifestPath: string;
	/** The full path of the first start address's file, or null when it wasn't saved. */
	homePath: string | null;
	/** Whether the mirror ended early and the finished copy that was in the folder is still there, `mirror.json` too. */
	isOldCopyKept: boolean;
};

/** A downloaded file that needs a name. */
export type SavedFile = {
	/** The key of its final address, from `getUrlKey`. */
	key: string;
	/** What it is, as in the `Content-Type` header. It decides the name's ending. "" when it isn't known. */
	contentType: string;
};

/** What is needed to rewrite the links of one saved file. */
export type RewriteContext = {
	/** The file's final address. Relative links start from it, unless the page has a `<base>`. */
	url: string;
	/** Where the file is saved: one of the paths in `savedPaths`. */
	localPath: string;
	/** Every saved address with its path, from `assignLocalPaths`, and those that redirect to one. */
	savedPaths: ReadonlyMap<string, string>;
};

/** A file with its links rewritten. */
export type RewriteResult = {
	text: string;
	/** How many links now lead to a saved file. */
	linkCount: number;
};

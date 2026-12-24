import type {
	MirrorEntry,
	MirrorManifest,
	MirrorManifestOptions,
	MirrorOptions,
	MirrorSummary,
	OldMirrorFile,
} from "../types/mirror";

import { VERSION } from "./appInfo";
import { isRecord } from "./typeGuards";

const TOOL = "webspider";
const MODE = "mirror";
/** The most addresses to list that were left out. A large site can link to any number of others. */
export const MAX_SKIPPED = 10_000;
/** A SHA-256 in hex. */
const HASH_PATTERN = /^[\da-f]{64}$/;

/** What only the finished mirror knows. */
type ManifestResult = Pick<
	MirrorManifest,
	"state" | "stopReason" | "stopError" | "entries" | "errors" | "skipped" | "hasMoreSkipped" | "oldFiles"
> &
	Pick<MirrorSummary, "rewrittenFiles" | "rewrittenLinks" | "truncated">;

/** Who made a mirror, and when. */
type ManifestStart = { startUrls: string[]; startedAt: Date; options: MirrorOptions };

/** What is known of the mirror that is in a folder already. */
export type PreviousMirror = {
	isFinished: boolean;
	/** The files it made. */
	files: OldMirrorFile[];
};

/**
 * Make the manifest of a mirror that has just started.
 * @param start Who started it, and when
 * @return The manifest: unfinished, without any file
 */
export function buildFirstManifest(start: ManifestStart): MirrorManifest {
	const result: ManifestResult = {
		state: "unfinished",
		stopReason: null,
		stopError: null,
		entries: [],
		errors: [],
		skipped: [],
		hasMoreSkipped: false,
		oldFiles: [],
		rewrittenFiles: 0,
		rewrittenLinks: 0,
		truncated: false,
	};
	return { ...buildManifest(start, result, 0), finishedAt: null };
}

/**
 * Make the manifest of a mirror.
 * @param start Who started it, and when
 * @param result What was saved, and how it ended
 * @param durationMs How long it took
 * @return The manifest, sorted, so that the same site gives the same one
 */
export function buildManifest(start: ManifestStart, result: ManifestResult, durationMs: number): MirrorManifest {
	const { state, stopReason, stopError, rewrittenFiles, rewrittenLinks, truncated } = result;
	const pages = result.entries.filter(({ kind }) => kind === "page").sort(compareUrls);
	const assets = result.entries.filter(({ kind }) => kind === "asset").sort(compareUrls);
	const entries = [...pages, ...assets];
	const skipped = [...result.skipped].sort(compareUrls).slice(0, MAX_SKIPPED);
	return {
		tool: TOOL,
		version: VERSION,
		mode: MODE,
		state,
		stopReason,
		stopError,
		startUrls: start.startUrls,
		startedAt: start.startedAt.toISOString(),
		// Not the clock again: it may have been set meanwhile.
		finishedAt: new Date(start.startedAt.getTime() + durationMs).toISOString(),
		durationMs,
		options: getManifestOptions(start.options),
		summary: {
			pages: pages.length,
			assets: assets.length,
			bytes: entries.reduce((sum, { size }) => sum + size, 0),
			errors: result.errors.filter((error) => error.result === "failed").length,
			blocked: result.errors.filter((error) => error.result === "blocked").length,
			skipped: skipped.length,
			rewrittenFiles,
			rewrittenLinks,
			truncated,
		},
		entries,
		errors: [...result.errors].sort(compareUrls),
		skipped,
		hasMoreSkipped: result.hasMoreSkipped || skipped.length < result.skipped.length,
		oldFiles: result.oldFiles,
	};
}

/**
 * Read a manifest that is in a folder already.
 * @param text The content of `mirror.json`
 * @return Which files that mirror made, or null when this tool didn't write it
 */
export function parseManifest(text: string): PreviousMirror | null {
	let manifest: unknown;
	try {
		manifest = JSON.parse(text);
	} catch {
		// Somebody else's file of the same name: the caller says so.
		return null;
	}
	if (!isRecord(manifest) || manifest.tool !== TOOL || manifest.mode !== MODE) return null;
	const { entries, oldFiles, state } = manifest;
	if (!Array.isArray(entries) || !Array.isArray(oldFiles)) return null;
	return { isFinished: state === "finished", files: [...entries, ...oldFiles].filter(isOwnFile).map(pickFile) };
}

/**
 * Pick the settings a manifest shows. One by one, so that a new one that holds a secret isn't in it by accident.
 * @param options The mirror's settings
 * @return The settings without header and cookie values, the user agent and paths
 */
function getManifestOptions(options: MirrorOptions): MirrorManifestOptions {
	return {
		depth: options.depth,
		concurrency: options.concurrency,
		delayMs: options.delayMs,
		timeoutMs: options.timeoutMs,
		waitMs: options.waitMs,
		maxUrls: options.maxUrls,
		maxFileBytes: options.maxFileBytes,
		maxTotalBytes: options.maxTotalBytes,
		include: [...options.include],
		exclude: [...options.exclude],
		accept: [...options.accept],
		reject: [...options.reject],
		sameDomain: options.sameDomain,
		noParent: options.noParent,
		spanHosts: options.spanHosts,
		ignoreRobots: options.ignoreRobots,
		ignoreHttpsErrors: options.ignoreHttpsErrors,
		blockMedia: options.blockMedia,
		convertLinks: options.convertLinks,
		hostFolders: options.hostFolders,
		skipExisting: options.skipExisting,
		headed: options.hasWindow,
		browser: options.browser.name,
		lang: options.lang,
	};
}

/** Check whether a listed file has all that is needed to know it again. */
function isOwnFile(file: unknown): file is Pick<MirrorEntry, "relPath"> & { hash: string } {
	return (
		isRecord(file) && typeof file.relPath === "string" && typeof file.hash === "string" && HASH_PATTERN.test(file.hash)
	);
}

/** Take a file's path and hash, and nothing else that its entry has. */
function pickFile({ relPath, hash }: OldMirrorFile): OldMirrorFile {
	return { relPath, hash };
}

/** Sort by address, the same on every computer. */
function compareUrls(a: { url: string }, b: { url: string }): number {
	return a.url < b.url ? -1 : Number(a.url > b.url);
}

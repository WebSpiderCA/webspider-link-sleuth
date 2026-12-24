import type { MirrorEntry, MirrorError, MirrorOptions, MirrorSkipped } from "../types/mirror";
import type { DownloadStore, StoredFile } from "./downloadStore";
import type { MirrorFolder } from "./mirrorFolder";
import type { MirrorItem, PlanFindings, SavedContent } from "./mirrorPlan";
import type { TextKind } from "./mirrorTexts";

import { StoreError } from "./downloadStore";
import { getErrorMessage } from "./errors";
import { assignLocalPaths } from "./localPaths";
import { getForeignText, MANIFEST_NAME, WORK_FOLDER_NAME } from "./mirrorFolder";
import { convertText, getNamingType, getTextKind, MAX_TEXT_BYTES } from "./mirrorTexts";

const LARGE_NOTE = "It is too large for its links to be changed";

type FinisherOptions = Pick<MirrorOptions, "convertLinks" | "hostFolders" | "skipExisting">;

/** A file with its place. */
type PlannedFile = {
	item: MirrorItem;
	content: SavedContent;
	kind: TextKind | null;
	/** Its entry in the manifest, with the size and hash it will have. */
	entry: MirrorEntry;
	/** What goes to its place, or null when the file that is there stays. */
	file: StoredFile | null;
};

/** A mirror whose files are ready to move to their places. */
export type PreparedMirror = {
	files: PlannedFile[];
	/** The path in the folder of every saved address, and of those that redirect to one. */
	savedPaths: Map<string, string>;
	/** Files that can't be put in their places. */
	errors: MirrorError[];
	/** Files that weren't prepared, because the disk failed. */
	skipped: MirrorSkipped[];
	/** How the disk failed, or null. */
	stopError: string | null;
	rewrittenFiles: number;
	rewrittenLinks: number;
};

/**
 * MirrorFinisher makes a working copy of what a crawl saved: it names the files, makes their links lead to each other,
 * and moves them to their places.
 */
export class MirrorFinisher {
	private folder: MirrorFolder;
	private store: DownloadStore;
	private options: FinisherOptions;

	/**
	 * Create the finisher for one mirror.
	 * @param folder Where the files go
	 * @param store Where they are now
	 * @param options The mirror's settings
	 */
	public constructor(folder: MirrorFolder, store: DownloadStore, options: FinisherOptions) {
		this.folder = folder;
		this.store = store;
		this.options = options;
	}

	/**
	 * Name the files and rewrite their links. Nothing in the folder changes yet.
	 * @param findings What the crawl saved
	 * @return A promise that resolves to the files. When the disk fails, they are those that were ready by then
	 */
	public async prepareFiles({ saved, redirects }: PlanFindings): Promise<PreparedMirror> {
		const mirror: PreparedMirror = {
			files: [],
			savedPaths: new Map<string, string>(),
			errors: [],
			skipped: [],
			stopError: null,
			rewrittenFiles: 0,
			rewrittenLinks: 0,
		};
		const planned = await this.planFiles(saved, mirror);
		addRedirects(planned, redirects, mirror.savedPaths);
		for (const file of planned) {
			try {
				if (mirror.stopError === null) {
					await this.prepareFile(file, mirror);
					mirror.files.push(file);
					continue;
				}
			} catch (err) {
				if (!(err instanceof StoreError)) throw err;
				mirror.stopError = getErrorMessage(err);
			}
			mirror.skipped.push({ url: file.item.url, reason: "stopped" });
			mirror.savedPaths.delete(file.item.url);
		}
		return mirror;
	}

	/**
	 * Move the files to their places.
	 * @param mirror The prepared files. One that can't be moved goes to the errors
	 * @return A promise that resolves when all have been tried
	 */
	public async placeFiles(mirror: PreparedMirror): Promise<void> {
		const placed: PlannedFile[] = [];
		for (const planned of mirror.files) {
			const { file, entry, content } = planned;
			try {
				if (file) await this.folder.place(file, entry.relPath);
				placed.push(planned);
			} catch (err) {
				mirror.errors.push(makeError(entry.url, content.status, getErrorMessage(err)));
				mirror.savedPaths.delete(entry.url);
			}
		}
		mirror.files = placed;
	}

	/**
	 * Give every file its place. One whose place is taken isn't saved, so links to it will lead to the site.
	 * @param saved The files
	 * @param mirror Gets their paths, and the errors
	 * @return A promise that resolves to the files that have a place
	 */
	private async planFiles(saved: PlanFindings["saved"], mirror: PreparedMirror): Promise<PlannedFile[]> {
		const { hostFolders, skipExisting } = this.options;
		const files = saved.map(({ item, content }) => ({ item, content, kind: getTextKind(item, content.contentType) }));
		const paths = assignLocalPaths(
			files.map(({ item, content, kind }) => ({
				key: item.url,
				contentType: getNamingType(kind, content.contentType),
			})),
			{ hasHostFolders: hostFolders, reservedNames: [MANIFEST_NAME, WORK_FOLDER_NAME] },
		);

		const planned: PlannedFile[] = [];
		for (const { item, content, kind } of files) {
			// Every file got one.
			const relPath = paths.get(item.url)!;
			const entry = makeEntry(item, content, relPath);
			let file: StoredFile | null = content.file;
			const problem = await this.findPlaceProblem(relPath, (size, ownHash) => {
				if (!skipExisting) return ownHash === null ? getForeignText(relPath) : null;
				Object.assign(entry, { size, hash: ownHash, note: undefined });
				file = null;
				return null;
			});
			if (problem !== null) {
				mirror.errors.push(makeError(item.url, content.status, problem));
				continue;
			}
			planned.push({ item, content, kind, entry, file });
			mirror.savedPaths.set(item.url, relPath);
		}
		return planned;
	}

	/**
	 * Find out why a file can't be put in its place.
	 * @param relPath The place
	 * @param judgeFile Says what is wrong with the file that is there already, or null
	 * @return A promise that resolves to what is wrong, or to null
	 */
	private async findPlaceProblem(
		relPath: string,
		judgeFile: (size: number, ownHash: string | null) => string | null,
	): Promise<string | null> {
		try {
			const state = await this.folder.checkPlace(relPath);
			if (state.type === "blocked") return state.error;
			return state.type === "file" ? judgeFile(state.size, state.ownHash) : null;
		} catch (err) {
			return getErrorMessage(err);
		}
	}

	/**
	 * Make a text file work from disk. Other files are ready as they are.
	 * @param planned The file
	 * @param mirror Has every file's path, and counts the links
	 * @return A promise that resolves when it is ready, and rejects with a StoreError when the disk fails
	 */
	private async prepareFile(planned: PlannedFile, mirror: PreparedMirror): Promise<void> {
		const { item, content, kind, entry, file } = planned;
		if (!file || !kind) return;
		const { contentType, form } = content;
		const isLarge = file.size > MAX_TEXT_BYTES;
		if (isLarge && this.options.convertLinks) entry.note = [entry.note, LARGE_NOTE].filter(Boolean).join(". ");
		// Chrome's own HTML must get its mark all the same: it is in UTF-8, whatever its label says.
		if (isLarge && form === "sent") return;

		const context =
			this.options.convertLinks && !isLarge
				? { url: item.url, localPath: entry.relPath, savedPaths: mirror.savedPaths }
				: null;
		// Chrome's own HTML is in UTF-8 and says so in its content type.
		const info = { kind, contentType, form, charset: item.charset };
		const { bytes, linkCount } = convertText(await this.store.read(file), info, context);
		planned.file = await this.store.saveBytes(bytes);
		await this.store.discard(file);
		entry.size = planned.file.size;
		entry.hash = planned.file.hash;
		mirror.rewrittenLinks += linkCount;
		if (linkCount > 0) mirror.rewrittenFiles++;
	}
}

/**
 * Give every address that redirects to a saved file the same path, and list them in the file's entry.
 * @param planned The saved files
 * @param redirects Where each address led
 * @param savedPaths Has the files' paths, and gets the others
 */
function addRedirects(
	planned: readonly PlannedFile[],
	redirects: ReadonlyMap<string, string>,
	savedPaths: Map<string, string>,
): void {
	const entries = new Map(planned.map(({ entry }) => [entry.url, entry]));
	for (const from of [...redirects.keys()].sort()) {
		// An address can answer with a file one time and redirect another time: the file counts.
		if (entries.has(from)) continue;
		const seen = new Set<string>();
		let to: string | undefined = from;
		while (to !== undefined && !entries.has(to) && !seen.has(to)) {
			seen.add(to);
			to = redirects.get(to);
		}
		const entry = to === undefined ? undefined : entries.get(to);
		if (!entry) continue;
		entry.redirectedFrom.push(from);
		savedPaths.set(from, entry.relPath);
	}
}

/**
 * Make a file's entry in the manifest.
 * @param item Its address
 * @param content What was saved
 * @param relPath Its place
 * @return The entry
 */
function makeEntry(item: MirrorItem, content: SavedContent, relPath: string): MirrorEntry {
	const { file, contentType, status, title, note } = content;
	return {
		url: item.url,
		redirectedFrom: [],
		relPath,
		kind: item.isOpened && getTextKind(item, contentType) === "html" ? "page" : "asset",
		contentType: getNamingType(null, contentType),
		status,
		size: file.size,
		hash: file.hash,
		depth: item.depth,
		title,
		note,
	};
}

/** Make the error of a file that was downloaded, but couldn't be put in its place. */
function makeError(url: string, status: number, error: string): MirrorError {
	return { url, result: "failed", status, error };
}

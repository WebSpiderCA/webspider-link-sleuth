import type { Stats } from "node:fs";
import type { MirrorManifest, OldMirrorFile } from "../types/mirror";
import type { StoredFile } from "./downloadStore";
import type { PreviousMirror } from "./mirrorManifest";

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readdir, readFile, realpath, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { getErrorMessage } from "./errors";
import { getNameKey } from "./fileNames";
import { parseManifest } from "./mirrorManifest";
import { resolveInside } from "./paths";
import { renderJson } from "./reportJson";
import { getErrorCode, getErrorHint, replaceFile, writeFiles } from "./safeFile";
import { isRecord } from "./typeGuards";

/** The mirror's list of its files. */
export const MANIFEST_NAME = "mirror.json";
/** The folder for temporary files. While it is there, a mirror is being made. */
export const WORK_FOLDER_NAME = ".webspider-mirror";
/** In it: which process is making the mirror. */
const OWNER_NAME = "owner.json";
const TOOL = "webspider";
/** Files that a system puts in a folder by itself. A folder with only these is empty to a person. */
export const SYSTEM_NAMES: ReadonlySet<string> = new Set([".ds_store", "thumbs.db", "desktop.ini"]);
/** How often to try again to remove the temporary files. Windows virus scanners hold a new file for a moment. */
const REMOVE_RETRIES = 5;

/** What is at a file's place in the folder. */
export type FilePlaceState =
	/** Nothing. */
	| { type: "free" }
	/** A file. `ownHash` is its hash when an earlier mirror made it and nobody has changed it since, or null. */
	| { type: "file"; ownHash: string | null; size: number }
	/** Something that no file can take the place of, or that would lead it out of the folder. */
	| { type: "blocked"; error: string };

/**
 * Open the folder a mirror is saved in, and keep other mirrors out of it. Nothing in it changes yet.
 * @param outputDir The folder, made when it isn't there
 * @param skipExisting Whether files that are there already are left alone. Any folder will do then
 * @return A promise that resolves to the folder, which the caller must close. It rejects, with nothing changed, when the
 * folder has files this tool didn't make, another mirror is being saved in it, or it can't be written
 */
export async function openMirrorFolder(outputDir: string, skipExisting: boolean): Promise<MirrorFolder> {
	let root: string;
	let isNew: boolean;
	try {
		isNew = (await mkdir(outputDir, { recursive: true })) !== undefined;
		// The folder itself may be a link: that was the user's choice. Nothing in it may be one.
		root = await realpath(outputDir);
	} catch (err) {
		throw new Error(`Can't make the folder '${outputDir}': ${getErrorMessage(err)}`, { cause: err });
	}
	try {
		const previous = await readPrevious(root);
		if (!previous && !skipExisting && !(await isEmpty(root))) {
			throw new Error(
				`The folder '${outputDir}' has files that this tool didn't make. Choose an empty folder, or use --skip-existing to keep them.`,
			);
		}
		await makeWorkFolder(root);
		// Read again: a mirror that was being saved may have ended meanwhile.
		return new MirrorFolder(root, isNew, await readPrevious(root));
	} catch (err) {
		if (isNew) await removeIfEmpty(root);
		throw err;
	}
}

/**
 * MirrorFolder is the folder a mirror is saved in. It knows which files in it are this tool's, replaces only those, and
 * never writes outside it.
 */
export class MirrorFolder {
	private root: string;
	private isNew: boolean;
	private previous: PreviousMirror | null;
	/** The hashes this tool gave a file, by its name in one letter case. */
	private ownHashes: Map<string, Set<string>>;
	/** The folders that are there and aren't links, by their paths in this one. */
	private checkedFolders: Set<string>;

	/**
	 * Create the folder. `openMirrorFolder` checks it first.
	 * @param root Its full path, without links
	 * @param isNew Whether it was made for this mirror
	 * @param previous The mirror that is in it, or null
	 */
	public constructor(root: string, isNew: boolean, previous: PreviousMirror | null) {
		this.root = root;
		this.isNew = isNew;
		this.previous = previous;
		this.ownHashes = new Map<string, Set<string>>();
		for (const { relPath, hash } of previous?.files ?? []) this.addOwnHash(relPath, hash);
		this.checkedFolders = new Set<string>();
	}

	/** Get the folder for temporary files. */
	public getWorkFolder(): string {
		return join(this.root, WORK_FOLDER_NAME);
	}

	/** Get the full path of `mirror.json`. */
	public getManifestPath(): string {
		return join(this.root, MANIFEST_NAME);
	}

	/** Get the full path of a file in the folder. It throws when that would be outside it. */
	public getFullPath(relPath: string): string {
		return resolveInside(this.root, relPath);
	}

	/** Get the mirror that was in the folder, or null when there was none. */
	public getPrevious(): PreviousMirror | null {
		return this.previous;
	}

	/**
	 * Look at a file's place. No link in the folder is followed.
	 * @param relPath The file's path in the folder, with "/" between names
	 * @return A promise that resolves to what is there
	 */
	public async checkPlace(relPath: string): Promise<FilePlaceState> {
		try {
			return await this.findPlaceState(relPath);
		} catch (err) {
			throw makePathError(relPath, "read", err);
		}
	}

	/** Look at a file's place, for `checkPlace`. */
	private async findPlaceState(relPath: string): Promise<FilePlaceState> {
		const folders = getFolders(relPath);
		for (const folder of folders) {
			if (this.checkedFolders.has(folder)) continue;
			const stats = await readStats(this.getFullPath(folder));
			if (!stats) return { type: "free" };
			const problem = getFolderProblem(folder, stats);
			if (problem) return { type: "blocked", error: problem };
			this.checkedFolders.add(folder);
		}
		const path = this.getFullPath(relPath);
		const stats = await readStats(path);
		if (!stats) return { type: "free" };
		if (!stats.isFile()) return { type: "blocked", error: `'${relPath}' in the folder is a link or a folder` };
		const hashes = this.ownHashes.get(getNameKey(relPath));
		const hash = hashes ? await hashFile(path) : "";
		return { type: "file", ownHash: hashes?.has(hash) ? hash : null, size: stats.size };
	}

	/**
	 * Move a finished file to its place. What this tool made earlier is replaced, and nothing else.
	 * @param file The file, in the work folder
	 * @param relPath Its path in the folder
	 * @return A promise that resolves when it is there. It rejects when it can't be, and then changes nothing
	 */
	public async place(file: StoredFile, relPath: string): Promise<void> {
		// Somebody may have put a file there since the first look.
		const state = await this.checkPlace(relPath);
		if (state.type === "blocked") throw new Error(state.error);
		if (state.type === "file" && state.ownHash === null) throw new Error(getForeignText(relPath));
		try {
			for (const folder of getFolders(relPath)) await this.makeFolder(folder);
			await replaceFile(file.path, this.getFullPath(relPath));
		} catch (err) {
			throw makePathError(relPath, "written", err);
		}
		// It may have to be replaced once more.
		this.addOwnHash(relPath, file.hash);
	}

	/**
	 * Write `mirror.json`.
	 * @param manifest The manifest
	 * @return A promise that resolves when it is on the disk. When it rejects, the old one is still there
	 */
	public async writeManifest(manifest: MirrorManifest): Promise<void> {
		const path = this.getManifestPath();
		// Not beside the old one: a program that ends here would leave it there, as somebody else's file.
		const tempPath = join(this.getWorkFolder(), MANIFEST_NAME);
		await writeFiles([{ path: tempPath, content: renderJson(manifest) }]);
		try {
			await replaceFile(tempPath, path);
		} catch (err) {
			throw new Error(`Can't write '${path}': ${getErrorMessage(err)}. ${getErrorHint(err)}`.trim(), { cause: err });
		}
	}

	/**
	 * Remove the temporary files, and the folder too when it was made for this mirror and nothing was saved in it.
	 * @return A promise that resolves when that is done. It rejects when temporary files are left
	 */
	public async close(): Promise<void> {
		await removeWorkFolder(this.root);
		if (this.isNew) await removeIfEmpty(this.root);
	}

	/** Note that this tool made a file with this hash. */
	private addOwnHash(relPath: string, hash: string): void {
		const key = getNameKey(relPath);
		this.ownHashes.set(key, (this.ownHashes.get(key) ?? new Set<string>()).add(hash));
	}

	/**
	 * Make a folder in this one, unless it is there.
	 * @param relPath Its path. The folder it is in must be there
	 * @return A promise that resolves when it is there and isn't a link
	 */
	private async makeFolder(relPath: string): Promise<void> {
		if (this.checkedFolders.has(relPath)) return;
		const path = this.getFullPath(relPath);
		try {
			await mkdir(path);
		} catch (err) {
			if (getErrorCode(err) !== "EEXIST") throw err;
			const stats = await readStats(path);
			const problem = stats && getFolderProblem(relPath, stats);
			if (problem) throw new Error(problem, { cause: err });
		}
		this.checkedFolders.add(relPath);
	}
}

/**
 * Say that a file isn't replaced.
 * @param relPath Its path in the folder
 * @return One sentence for people to read
 */
export function getForeignText(relPath: string): string {
	return `There is a file '${relPath}' in the folder that this tool didn't make, or that was changed since`;
}

/**
 * Get the files of an earlier mirror that a new one didn't save again.
 * @param previous The earlier mirror
 * @param relPaths The paths of the new one's files
 * @return Those files, each path and hash once
 */
export function getOldFiles(previous: PreviousMirror | null, relPaths: Iterable<string>): OldMirrorFile[] {
	const newKeys = new Set([...relPaths].map(getNameKey));
	const files = (previous?.files ?? []).filter(({ relPath }) => !newKeys.has(getNameKey(relPath)));
	return [...new Map(files.map((file) => [`${file.hash} ${file.relPath}`, file])).values()];
}

/** Say that a file's place can't be used. Without the full path that Node gives: the message goes into `mirror.json`. */
function makePathError(relPath: string, action: "read" | "written", err: unknown): unknown {
	const code = getErrorCode(err);
	if (!code) return err;
	return new Error(`'${relPath}' can't be ${action} (${code}). ${getErrorHint(err)}`.trim(), { cause: err });
}

/** Get the folders a file is in, the outermost first: "a" and "a/b" for "a/b/c.html". */
function getFolders(relPath: string): string[] {
	const names = relPath.split("/").slice(0, -1);
	return names.map((_name, index) => names.slice(0, index + 1).join("/"));
}

/**
 * Say why no file can be saved in a folder.
 * @param relPath Its path
 * @param stats What is there. A junction on Windows counts as a link
 * @return The reason, or null when it is a real folder
 */
function getFolderProblem(relPath: string, stats: Stats): string | null {
	if (stats.isSymbolicLink()) return `'${relPath}' in the folder is a link to another place`;
	return stats.isDirectory() ? null : `'${relPath}' in the folder is a file, and a folder is needed there`;
}

/**
 * Look at what a path is, without following a link.
 * @param path The path
 * @return A promise that resolves to what is there, or to null when nothing is
 */
async function readStats(path: string): Promise<Stats | null> {
	try {
		return await lstat(path);
	} catch (err) {
		if (["ENOENT", "ENOTDIR"].includes(getErrorCode(err))) return null;
		throw err;
	}
}

/**
 * Read the manifest that is in a folder.
 * @param root The folder
 * @return A promise that resolves to what it says, or to null when there is none. It rejects when somebody else's file
 * has its name
 */
async function readPrevious(root: string): Promise<PreviousMirror | null> {
	const path = join(root, MANIFEST_NAME);
	const stats = await readStats(path);
	if (!stats) return null;
	const previous = stats.isFile() ? parseManifest(await readFile(path, "utf8")) : null;
	if (!previous) throw new Error(`'${path}' isn't a mirror's list of files. Choose another folder.`);
	return previous;
}

/** Check whether a folder has nothing in it but what a system or an earlier mirror's work folder put there. */
async function isEmpty(root: string): Promise<boolean> {
	const names = await readdir(root);
	return names.every((name) => name === WORK_FOLDER_NAME || SYSTEM_NAMES.has(name.toLowerCase()));
}

/**
 * Make the folder for temporary files. Only one process can.
 * @param root The folder it goes in
 * @return A promise that resolves when it is there. It rejects when another mirror is being saved in the folder
 */
async function makeWorkFolder(root: string): Promise<void> {
	const path = join(root, WORK_FOLDER_NAME);
	try {
		await mkdir(path);
	} catch (err) {
		if (getErrorCode(err) !== "EEXIST") {
			throw new Error(`Can't write in the folder '${root}'. ${getErrorHint(err)}`.trim(), { cause: err });
		}
		const owner = await readOwner(path);
		if (owner === null || isRunning(owner)) {
			throw new Error(
				`Another mirror is being saved in '${root}'. Wait until it is done. If none is, delete '${path}'.`,
				{ cause: err },
			);
		}
		await removeWorkFolder(root);
		await mkdir(path);
	}
	await writeFile(join(path, OWNER_NAME), JSON.stringify({ tool: TOOL, pid: process.pid }));
}

/**
 * Read which process made a work folder.
 * @param path The folder
 * @return A promise that resolves to the process's number, or to null when that isn't known
 */
async function readOwner(path: string): Promise<number | null> {
	if (!(await readStats(path))?.isDirectory()) return null;
	try {
		const owner: unknown = JSON.parse(await readFile(join(path, OWNER_NAME), "utf8"));
		return isRecord(owner) && owner.tool === TOOL && Number.isInteger(owner.pid) ? Number(owner.pid) : null;
	} catch {
		// It isn't there yet, or isn't ours. Either way the folder stays.
		return null;
	}
}

/** Check whether a process still runs. Another one may have its number by now: then this says yes too. */
function isRunning(pid: number): boolean {
	try {
		// Signal 0 does nothing but look.
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return getErrorCode(err) !== "ESRCH";
	}
}

/** Remove the work folder and what is in it. Links in it are removed, not followed. */
async function removeWorkFolder(root: string): Promise<void> {
	await rm(join(root, WORK_FOLDER_NAME), { recursive: true, force: true, maxRetries: REMOVE_RETRIES });
}

/** Remove a folder when nothing is in it. */
async function removeIfEmpty(root: string): Promise<void> {
	await rmdir(root).catch(() => {
		/* Something is in it, so it stays. */
	});
}

/** Get the SHA-256 of a file, in hex. */
async function hashFile(path: string): Promise<string> {
	const hash = createHash("sha256");
	for await (const piece of createReadStream(path) as AsyncIterable<Buffer>) hash.update(piece);
	return hash.digest("hex");
}

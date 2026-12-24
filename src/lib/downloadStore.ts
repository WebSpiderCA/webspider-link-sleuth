import type { FileHandle } from "node:fs/promises";

import { createHash } from "node:crypto";
import { open, readFile, rm } from "node:fs/promises";
import { join } from "node:path";

import { formatBytes, formatDuration, formatQuantity } from "./format";
import { getErrorCode, getErrorHint } from "./safeFile";

/** What temporary files are called, after their number. */
const TEMP_ENDING = ".tmp";
/** The most time for a body whose length the site doesn't tell. A radio station's never ends. */
const ENDLESS_LIMIT_MS = 5 * 60 * 1000;

/** Opens a new file for writing. Tests replace it, to have writes fail. */
export type OpenNewFile = (path: string) => Promise<Pick<FileHandle, "writeFile" | "close">>;

type DownloadStoreOptions = {
	/** The largest file, in bytes. */
	maxFileBytes: number;
	/** The most in all files together, in bytes. */
	maxTotalBytes: number;
	openFile?: OpenNewFile;
	/** The most time for a body of unknown length, in milliseconds. */
	endlessLimitMs?: number;
};

/** A file that was saved whole, under a temporary name. */
export type StoredFile = {
	path: string;
	size: number;
	/** SHA-256, in hex. */
	hash: string;
};

/** What came of saving a body. Without a file, nothing of it is left on the disk. */
export type StoreResult =
	| { file: StoredFile }
	| {
			file: null;
			/** The limit it passed, or "broken" when it isn't the whole body. */
			problem: "max-size" | "max-total-size" | "broken";
			/** For people to read. */
			detail: string;
	  };

/** Says that a file couldn't be written. That is about this computer, not the site, so the mirror ends. */
export class StoreError extends Error {}

/**
 * DownloadStore writes downloads to temporary files as they come, so that none is ever whole in memory, and keeps to the
 * mirror's limits.
 */
export class DownloadStore {
	private folder: string;
	private maxFileBytes: number;
	private maxTotalBytes: number;
	private openFile: OpenNewFile;
	private endlessLimitMs: number;
	private fileCount: number;
	/** The bytes in the files that are there, unfinished ones included. */
	private totalBytes: number;
	private isTotalReached: boolean;

	/**
	 * Create the store for one mirror.
	 * @param folder The folder for the temporary files. It must exist
	 * @param options The limits, and what opens files
	 */
	public constructor(folder: string, options: DownloadStoreOptions) {
		this.folder = folder;
		this.maxFileBytes = options.maxFileBytes;
		this.maxTotalBytes = options.maxTotalBytes;
		this.openFile = options.openFile ?? ((path) => open(path, "wx"));
		this.endlessLimitMs = options.endlessLimitMs ?? ENDLESS_LIMIT_MS;
		this.fileCount = 0;
		this.totalBytes = 0;
		this.isTotalReached = false;
	}

	/** Check whether a file didn't fit any more. Nothing new should be downloaded then. */
	public isFull(): boolean {
		return this.isTotalReached;
	}

	/**
	 * Save a body.
	 * @param body The body, in pieces
	 * @param expectedSize How many bytes it must have, or null when that isn't known
	 * @return A promise that resolves to the file, or to why there is none. It rejects with a StoreError when it can't be
	 * written, and with the body's own error when that breaks off
	 */
	public async save(
		body: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
		expectedSize: number | null,
	): Promise<StoreResult> {
		if (expectedSize !== null) {
			const problem = this.findLimit(expectedSize, expectedSize);
			if (problem) return problem;
		}
		const startedAt = performance.now();
		const hash = createHash("sha256");
		let size = 0;
		let problem: StoreResult | null = null;
		const path = await this.writeFile(async (write) => {
			try {
				for await (const piece of body) {
					size += piece.length;
					this.totalBytes += piece.length;
					problem = this.findLimit(size, 0);
					if (!problem && expectedSize === null && performance.now() - startedAt > this.endlessLimitMs) {
						const limit = formatDuration(this.endlessLimitMs);
						problem = makeBroken(`It didn't end within ${limit}, and the site doesn't say how long it is`);
					}
					if (problem) return false;
					hash.update(piece);
					await write(piece);
				}
			} catch (err) {
				this.totalBytes -= size;
				throw err;
			}
			if (expectedSize !== null && size !== expectedSize) {
				problem = makeBroken(`${formatQuantity(size, "byte")} came instead of ${expectedSize}`);
			}
			return problem === null;
		});
		if (path !== null) return { file: { path, size, hash: hash.digest("hex") } };
		this.totalBytes -= size;
		// Never null: without a problem there is a file.
		return problem!;
	}

	/**
	 * Save something this program made. The limits don't hold for it.
	 * @param bytes The content
	 * @return A promise that resolves to the file, and rejects with a StoreError when it can't be written
	 */
	public async saveBytes(bytes: Uint8Array): Promise<StoredFile> {
		const path = await this.writeFile(async (write) => {
			await write(bytes);
			return true;
		});
		this.totalBytes += bytes.length;
		return { path: path!, size: bytes.length, hash: createHash("sha256").update(bytes).digest("hex") };
	}

	/**
	 * Read a file again.
	 * @param file The file
	 * @return A promise that resolves to its bytes, and rejects with a StoreError when it can't be read
	 */
	public async read({ path }: StoredFile): Promise<Uint8Array> {
		try {
			return await readFile(path);
		} catch (err) {
			throw makeStoreError("read", err);
		}
	}

	/**
	 * Remove a file that isn't needed.
	 * @param file The file
	 * @return A promise that resolves when it is gone. It never rejects: the whole folder goes in the end
	 */
	public async discard(file: StoredFile): Promise<void> {
		this.totalBytes -= file.size;
		await removeFile(file.path);
	}

	/**
	 * Write a new file, and remove it again when that fails or it isn't wanted.
	 * @param fill Writes its content. False when the file isn't to stay
	 * @return A promise that resolves to its path, or to null when it didn't stay
	 */
	private async writeFile(
		fill: (write: (piece: Uint8Array) => Promise<void>) => Promise<boolean>,
	): Promise<string | null> {
		const path = join(this.folder, `${++this.fileCount}${TEMP_ENDING}`);
		const runStep = async <T>(step: () => Promise<T>): Promise<T> => {
			try {
				return await step();
			} catch (err) {
				throw makeStoreError("written", err);
			}
		};
		const file = await runStep(() => this.openFile(path));
		let isKept = false;
		try {
			try {
				isKept = await fill((piece) => runStep(() => file.writeFile(piece)));
			} catch (err) {
				await file.close().catch(() => {
					/* The first error matters more. */
				});
				throw err;
			}
			// A disk can say only now that it is full.
			await runStep(() => file.close());
		} catch (err) {
			isKept = false;
			throw err;
		} finally {
			if (!isKept) await removeFile(path);
		}
		return isKept ? path : null;
	}

	/**
	 * Check a size against the limits.
	 * @param size The size of the file so far
	 * @param added What isn't in the total yet
	 * @return The limit it passes, or null
	 */
	private findLimit(size: number, added: number): Extract<StoreResult, { file: null }> | null {
		if (size > this.maxFileBytes) {
			return { file: null, problem: "max-size", detail: `Larger than ${formatBytes(this.maxFileBytes)}` };
		}
		if (this.totalBytes + added <= this.maxTotalBytes) return null;
		this.isTotalReached = true;
		const detail = `The mirror would be larger than ${formatBytes(this.maxTotalBytes)}`;
		return { file: null, problem: "max-total-size", detail };
	}
}

/**
 * Say that the disk failed. Without the file's path: the message goes into `mirror.json`.
 * @param action What couldn't be done
 * @param err The error
 * @return The error to throw
 */
function makeStoreError(action: "read" | "written", err: unknown): StoreError {
	const hint = getErrorHint(err);
	const code = getErrorCode(err) || "unknown error";
	return new StoreError(`A temporary file can't be ${action} (${code}).${hint ? ` ${hint}` : ""}`, { cause: err });
}

/** Say that a body isn't whole. */
function makeBroken(detail: string): StoreResult {
	return { file: null, problem: "broken", detail };
}

/** Remove a file. When that fails, it goes with its folder. */
async function removeFile(path: string): Promise<void> {
	await rm(path, { force: true }).catch(() => {
		/* The folder is removed at the end, and says so when it can't be. */
	});
}

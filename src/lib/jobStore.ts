import type { JobLogLine, JobResult, JobView } from "../types/app";
import type { Logger } from "../types/logger";

import { readdir, readFile, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

import { getErrorMessage } from "./errors";
import { writeFiles } from "./safeFile";
import { isRecord } from "./typeGuards";

/** What is kept of a job that has ended. It holds no secrets. */
export type SavedJob = {
	/** Another number means another version's file, which this one can't read. */
	format: 1;
	view: JobView;
	log: JobLogLine[];
	result: JobResult | null;
	fileNames: string[];
	hasPage: boolean;
};

const FILE_PATTERN = /^([\da-f]{16})\.json$/;
/** The statuses of a job that has ended. */
export const END_STATUSES: ReadonlySet<string> = new Set(["finished", "cancelled", "failed"]);

/**
 * JobStore keeps ended jobs on the disk, each in a file of its own. So two apps that are open at once don't lose each
 * other's jobs.
 */
export class JobStore {
	private dir: string;
	private logger: Logger;

	/**
	 * Create the store.
	 * @param dir The folder for its files. It must exist
	 * @param logger Gets a warning when a file can't be used
	 */
	public constructor(dir: string, logger: Logger) {
		this.dir = dir;
		this.logger = logger;
	}

	/**
	 * Read the jobs. A file that can't be read is left out, with a warning.
	 * @return A promise that resolves to them, in any order
	 */
	public async load(): Promise<SavedJob[]> {
		const jobs: SavedJob[] = [];
		for (const name of await readdir(this.dir)) {
			const id = FILE_PATTERN.exec(name)?.[1];
			if (id === undefined) continue;
			try {
				const job: unknown = JSON.parse(await readFile(join(this.dir, name), "utf8"));
				if (!isSavedJob(job, id)) throw new Error("it is from another version, or damaged");
				jobs.push(job);
			} catch (err) {
				this.logger.warn(`WARN: A job of the list can't be read: file=${name} reason="${getErrorMessage(err)}"`);
			}
		}
		return jobs;
	}

	/**
	 * Keep a job. A failure is only a warning: the job's own files are written already.
	 * @param job What to keep of it
	 * @return A promise that resolves when that is done, or has failed
	 */
	public async save(job: SavedJob): Promise<void> {
		try {
			await writeFiles([{ path: this.getPath(job.view.id), content: [JSON.stringify(job)] }]);
		} catch (err) {
			this.logger.warn(`WARN: The job won't be in the list next time: ${getErrorMessage(err)}`);
		}
	}

	/**
	 * Forget a job. The files in its folder stay.
	 * @param id The job
	 * @return A promise that resolves when that is done, or has failed
	 */
	public async remove(id: string): Promise<void> {
		try {
			await rm(this.getPath(id), { force: true });
		} catch (err) {
			this.logger.warn(`WARN: The job will be in the list again next time: ${getErrorMessage(err)}`);
		}
	}

	/** Get the path of a job's file. */
	private getPath(id: string): string {
		return join(this.dir, `${id}.json`);
	}
}

/**
 * Check what the server itself relies on in a file. The rest goes to the page as it is.
 * @param value What the file holds
 * @param id The job its name says it is
 * @return True when it is a job that this version wrote
 */
function isSavedJob(value: unknown, id: string): value is SavedJob {
	if (!isRecord(value) || value.format !== 1) return false;
	const { view, log, fileNames } = value;
	return (
		isRecord(view) &&
		view.id === id &&
		(view.mode === "check" || view.mode === "mirror") &&
		typeof view.status === "string" &&
		END_STATUSES.has(view.status) &&
		typeof view.folder === "string" &&
		isAbsolute(view.folder) &&
		typeof view.createdAt === "string" &&
		isRecord(view.settings) &&
		Array.isArray(log) &&
		Array.isArray(fileNames) &&
		fileNames.every((name) => typeof name === "string")
	);
}

import type { JobMode, OutputChoice, OutputPlace } from "../types/app";
import type { Stats } from "node:fs";

import { randomBytes } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";

import { getErrorMessage } from "./errors";
import { cleanName, getNameKey } from "./fileNames";
import { AppError } from "./httpReplies";
import { MANIFEST_NAME, SYSTEM_NAMES } from "./mirrorFolder";
import { getRunFolderName } from "./paths";
import { REPORT_FILE_NAMES } from "./reportWriter";
import { getErrorCode } from "./safeFile";

/** The place that is always there: the app's own output folder. */
const BASE_PLACE = "base";
/** The app's own data, in the base folder. A name that starts with a dot can't be chosen for a job. */
const DATA_FOLDER_NAME = ".webspider-app";
const PROFILE_FOLDER_NAME = "browser-profile";
const JOBS_FOLDER_NAME = "jobs";
/** Only the user may look in it: the browser profile has their logins. Windows goes by the home folder's rules. */
const PRIVATE_MODE = 0o700;

const PLACE_ID_BYTES = 8;
/** The most folders that a user can pick in one session. The oldest one is forgotten then. */
const MAX_PICKED_PLACES = 20;
const MAX_NAME_LENGTH = 100;
/** Linux counts a name's bytes: a hundred Chinese characters are too many. */
const MAX_NAME_BYTES = 255;
/** The most tries to find an automatic name that isn't taken. */
const MAX_NAME_TRIES = 1000;

/** How a check's `report.json` starts. A user's own file of that name doesn't. */
const REPORT_START_PATTERN = /^\{\s*"tool": "webspider",\s*"version": "[^"]*",\s*"mode": "check",/;
const REPORT_START_BYTES = 200;

const OUTPUT_FIELD = "output";
const NAME_FIELD = "output.name";

/** What decides which folder a job gets. */
type FolderQuestion = {
	choice: OutputChoice | undefined;
	mode: JobMode;
	/** The first start address, for an automatic name. */
	startUrl: URL;
	/** Says whether a job that hasn't ended writes in a folder. */
	isInUse: (folder: string) => boolean;
	/** Gets the folder of an earlier job of the same mode, or null when there is no such job. */
	findJobFolder: (jobId: string) => string | null;
};

/**
 * OutputPlaces decides where jobs write. A request can only choose among the places here: the app's own folder, and those
 * the user picked in the desktop app. No path in a request is ever used.
 */
export class OutputPlaces {
	private baseDir: string;
	private places: OutputPlace[];

	/**
	 * Create the places. `open` makes the folders.
	 * @param baseDir The full path of the app's output folder
	 */
	public constructor(baseDir: string) {
		this.baseDir = baseDir;
		this.places = [];
	}

	/** Make the app's folders. It throws when they can't be made. */
	public open(): void {
		try {
			mkdirSync(this.baseDir, { recursive: true });
			mkdirSync(this.getJobsDir(), { recursive: true, mode: PRIVATE_MODE });
			// Links on the way to it are the user's own choice. Below it, none is followed.
			this.places = [{ id: BASE_PLACE, path: realpathSync.native(this.baseDir) }];
		} catch (err) {
			throw new Error(`Can't make the folder '${this.baseDir}': ${getErrorMessage(err)}`, { cause: err });
		}
	}

	/** Get the folders that a request can choose, the app's own first. */
	public getPlaces(): OutputPlace[] {
		return this.places.map((place) => ({ ...place }));
	}

	/** Get the folder of the app's own data. */
	public getDataDir(): string {
		return join(this.baseDir, DATA_FOLDER_NAME);
	}

	/** Get the folder of the browser profile that keeps logins. */
	public getProfileDir(): string {
		return join(this.getDataDir(), PROFILE_FOLDER_NAME);
	}

	/** Get the folder of the list of jobs. */
	public getJobsDir(): string {
		return join(this.getDataDir(), JOBS_FOLDER_NAME);
	}

	/**
	 * Add a folder that the user picked in a window of the computer's own. Never call it with a path from a request.
	 * @param path The folder
	 * @return Its place. It throws when it isn't a folder
	 */
	public addPicked(path: string): OutputPlace {
		let realPath: string;
		try {
			realPath = realpathSync.native(path);
			if (!statSync(realPath).isDirectory()) throw new Error("it isn't a folder");
		} catch (err) {
			throw new AppError("bad-folder", `This folder can't be used: ${getErrorMessage(err)}.`);
		}
		const known = this.places.find((place) => place.path === realPath);
		if (known) return { ...known };
		const place = { id: randomBytes(PLACE_ID_BYTES).toString("hex"), path: realPath };
		const [base, ...picked] = this.places;
		this.places = [base, ...[...picked, place].slice(-MAX_PICKED_PLACES)];
		return { ...place };
	}

	/**
	 * Decide which folder a job gets. Nothing is made yet. It doesn't wait for anything, so two requests can't get the same
	 * folder.
	 * @param question What the request wants, and what is in use
	 * @return The folder's full path. It throws an `AppError` when the job can't have it
	 */
	public chooseFolder(question: FolderQuestion): string {
		const { choice, mode, isInUse } = question;
		if (choice === undefined) return this.makeFolderName(question);
		const folder = "job" in choice ? question.findJobFolder(choice.job) : this.getPlacePath(choice.place, choice.name);
		if (folder === null) throw new AppError("bad-folder", "There is no such job of this kind any more.", OUTPUT_FIELD);
		if (isInUse(folder)) {
			throw new AppError(
				"folder-in-use",
				"Another job is writing in this folder. Wait until it is done.",
				OUTPUT_FIELD,
			);
		}
		checkContent(folder, mode);
		return folder;
	}

	/**
	 * Get a new folder with an automatic name.
	 * @param question What is in use, and what to name it after
	 * @return Its full path. Nothing is there yet
	 */
	private makeFolderName({ mode, startUrl, isInUse }: FolderQuestion): string {
		const name = getRunFolderName(mode, startUrl, new Date());
		for (let count = 1; count <= MAX_NAME_TRIES; count++) {
			const folder = join(this.places[0].path, count === 1 ? name : `${name}-${count}`);
			if (!isInUse(folder) && readStats(folder) === null) return folder;
		}
		throw new AppError("bad-folder", "There is no free name for the folder. Give it one.", OUTPUT_FIELD);
	}

	/**
	 * Get the path of a place, or of a folder in it.
	 * @param placeId The place
	 * @param name The folder's name, or undefined for the place itself
	 * @return The full path. It throws when there is no such place, or the name can't be used
	 */
	private getPlacePath(placeId: string, name: string | undefined): string {
		const place = this.places.find(({ id }) => id === placeId);
		if (!place) throw new AppError("bad-folder", "This folder isn't available any more. Pick it again.", OUTPUT_FIELD);
		if (name === undefined) {
			// Everything of the app is in there.
			if (placeId === BASE_PLACE) throw new AppError("bad-folder", "Give the folder a name.", NAME_FIELD);
			return place.path;
		}
		checkFolderName(name);
		return join(place.path, name);
	}
}

/**
 * Get the text that two folders share when they are the same one.
 * @param folder Its full path
 * @param platform The system. Only Linux takes "A" and "a" for two folders
 * @return The text to compare
 */
export function getFolderKey(folder: string, platform: NodeJS.Platform = process.platform): string {
	return platform === "linux" ? folder : getNameKey(folder);
}

/**
 * Check a folder's name from a request: one name, that every system takes as it is.
 * @param name The name. It throws when it can't be used
 */
function checkFolderName(name: string): void {
	if (name.length <= MAX_NAME_LENGTH && Buffer.byteLength(name) > MAX_NAME_BYTES) {
		throw new AppError("bad-folder", "This name is too long for a folder. Use a shorter one.", NAME_FIELD);
	}
	const isGood =
		name.length <= MAX_NAME_LENGTH &&
		!name.startsWith(".") &&
		!name.startsWith(" ") &&
		// It would be read as a part of an address.
		!name.includes("%") &&
		cleanName(name) === name;
	if (isGood) return;
	throw new AppError(
		"bad-folder",
		`This can't be a folder's name. Use at most ${MAX_NAME_LENGTH} letters, digits, spaces, "-" and "_".`,
		NAME_FIELD,
	);
}

/**
 * Check that a job may write in a folder that is there already.
 * @param folder The folder
 * @param mode What the job does. For a mirror, `openMirrorFolder` looks at what is in it. It throws when the job may not
 */
function checkContent(folder: string, mode: JobMode): void {
	const stats = readStats(folder);
	if (stats === null) return;
	if (!stats.isDirectory()) {
		throw new AppError("bad-folder", "There is a file or a link with this name. Choose another folder.", OUTPUT_FIELD);
	}
	if (mode === "mirror") return;
	// A report's files have ordinary names, such as "sitemap.xml": they could take the place of the user's own.
	if (isEmptyFolder(folder) || isCheckFolder(folder)) return;
	throw new AppError("bad-folder", "This folder has other files in it. Choose an empty or new one.", OUTPUT_FIELD);
}

/**
 * Check whether a folder has nothing in it but what a system puts there by itself.
 * @param folder The folder
 * @return True when it is as good as empty. It throws when the folder can't be read
 */
function isEmptyFolder(folder: string): boolean {
	try {
		return readdirSync(folder).every((name) => SYSTEM_NAMES.has(name.toLowerCase()));
	} catch (err) {
		throw makeFolderError(err);
	}
}

/**
 * Check whether a folder is an earlier check's: a check has written its report there, so the files that the next one
 * replaces are a report's too. What else the user has put there stays, but not under the names of a report's files.
 * @param folder The folder
 * @return True when it is, and not also a mirror's
 */
function isCheckFolder(folder: string): boolean {
	// Asked by name, so that the disk decides whether "Mirror.json" is the same file.
	if (readStats(join(folder, MANIFEST_NAME)) !== null) return false;
	const path = join(folder, REPORT_FILE_NAMES.json);
	if (!readStats(path)?.isFile()) return false;
	try {
		return REPORT_START_PATTERN.test(readStart(path, REPORT_START_BYTES));
	} catch (err) {
		throw makeFolderError(err);
	}
}

/**
 * Read the first bytes of a file. The whole report can be larger than a text may be.
 * @param path The file
 * @param maxBytes How many bytes to read at most
 * @return The bytes as text
 */
function readStart(path: string, maxBytes: number): string {
	const file = openSync(path, "r");
	try {
		const bytes = Buffer.alloc(maxBytes);
		return bytes.toString("utf8", 0, readSync(file, bytes, 0, maxBytes, 0));
	} finally {
		closeSync(file);
	}
}

/** Look at what is at a path, without following a link. Null when nothing is. */
function readStats(path: string): Stats | null {
	try {
		return lstatSync(path);
	} catch (err) {
		if (getErrorCode(err) === "ENOENT") return null;
		throw makeFolderError(err);
	}
}

/**
 * Say why the folder that a request wants can't be looked at.
 * @param err What went wrong
 * @return The error for the request
 */
function makeFolderError(err: unknown): AppError {
	return new AppError("bad-folder", `This folder can't be used: ${getErrorMessage(err)}.`, OUTPUT_FIELD);
}

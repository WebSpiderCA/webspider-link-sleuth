import type { SavedFile } from "../types/mirror";

import { posix } from "node:path";

import { splitEnding } from "./fileEndings";
import { cleanName, getCode, getNameKey, shortenName } from "./fileNames";

/** How to name the files. */
type LocalPathOptions = {
	/** Whether each host gets a folder of its own. False for `--no-host-dirs`. */
	hasHostFolders?: boolean;
	/** Names in the output folder that no file or folder of a site may take, such as "mirror.json". */
	reservedNames?: readonly string[];
};

/** A path in parts, so that a code can be added to the name. */
type PathParts = {
	/** The folders, each with a "/" after it. */
	folder: string;
	stem: string;
	/** The ending with its dot. */
	ending: string;
};

/** The name of the page a folder's address shows. */
const INDEX_NAME = "index";
/** Where files with a too long path go. */
const LONG_PATH_FOLDER = "_long";
/** Comes between a name and the code of its query. */
const QUERY_MARK = "__q-";

/** The most bytes in one name, the room for a code included. Systems allow 255, but encrypted folders on Linux only 143. */
const MAX_NAME_BYTES = 100;
/** The most bytes in a host's folder, so that `<host>/_long/<name>` always fits in a path. */
const MAX_HOST_BYTES = 70;
/** The same for a path. Windows allows 260 characters with the output folder; this leaves 69 for that. */
const MAX_PATH_BYTES = 190;
/** The room every file's name keeps for "-", a code and a counter, for when another file already has its path. */
const CODE_ROOM_BYTES = 12;

/**
 * Give every downloaded file a path inside the output folder. No two files get the same one, on any system, and the
 * same files always get the same paths, in whatever order they are listed.
 * @param files Every downloaded file, once each. When a key is listed twice, the first one counts
 * @param options How to name them
 * @return The path of each key, with "/" between names. It never leads outside the output folder
 */
export function assignLocalPaths(files: readonly SavedFile[], options: LocalPathOptions = {}): Map<string, string> {
	const partsByKey = new Map<string, PathParts>();
	for (const file of files) {
		if (!partsByKey.has(file.key)) partsByKey.set(file.key, getPathParts(file, options));
	}

	// The folders stay as they are, so all of them are known before the first file is named.
	const takenKeys = new Set<string>();
	for (const { folder } of partsByKey.values()) {
		for (let end = folder.indexOf("/"); end >= 0; end = folder.indexOf("/", end + 1)) {
			takenKeys.add(getNameKey(folder.slice(0, end)));
		}
	}

	const paths = new Map<string, string>();
	for (const key of [...partsByKey.keys()].sort()) {
		const path = getFreePath(partsByKey.get(key)!, getCode(key), takenKeys);
		takenKeys.add(getNameKey(path));
		paths.set(key, path);
	}
	return paths;
}

/**
 * Get the address that leads from one saved file to another.
 * @param fromPath The path of the file with the link
 * @param toPath The path of the file it leads to
 * @return A relative address. It has no spaces, commas, colons or quotes, so it can stand in a `srcset` too
 */
export function getRelativeAddress(fromPath: string, toPath: string): string {
	// From "/", or the result would depend on the current folder.
	const relativePath = posix.relative(posix.dirname(`/${fromPath}`), `/${toPath}`);
	return relativePath
		.split("/")
		.map((name) => encodeURIComponent(name).replaceAll("'", "%27"))
		.join("/");
}

/**
 * Work out the path a file would like to have.
 * @param file The file
 * @param options How to name it
 * @return The path, which another file can want too
 */
function getPathParts(
	{ key, contentType }: SavedFile,
	{ hasHostFolders = true, reservedNames = [] }: LocalPathOptions,
): PathParts {
	const url = new URL(key);
	const folders = url.pathname.split("/").filter(Boolean);
	const fileName = url.pathname.endsWith("/") ? "" : folders.pop();
	const names = folders.map((folder) => shortenName(cleanName(folder), MAX_NAME_BYTES));
	if (hasHostFolders) {
		const host = url.port ? `${url.hostname}_${url.port}` : url.hostname;
		names.unshift(shortenName(cleanName(host), MAX_HOST_BYTES));
	}

	const { stem, ending } = splitEnding(fileName ? cleanName(fileName) : INDEX_NAME, contentType);
	const suffix = (url.search ? QUERY_MARK + getCode(url.search) : "") + `.${ending}`;
	const parts = {
		folder: names.map((name) => `${name}/`).join(""),
		stem: shortenName(stem, MAX_NAME_BYTES - CODE_ROOM_BYTES - suffix.length),
		ending: suffix,
	};
	if (Buffer.byteLength(parts.folder + parts.stem + parts.ending) + CODE_ROOM_BYTES > MAX_PATH_BYTES) {
		parts.folder = `${hasHostFolders ? `${names[0]}/` : ""}${LONG_PATH_FOLDER}/`;
		parts.stem += `-${getCode(key)}`;
	}

	const [rootName] = (parts.folder + parts.stem + parts.ending).split("/", 1);
	if (reservedNames.some((name) => getNameKey(name) === getNameKey(rootName))) {
		if (parts.folder) parts.folder = `_${parts.folder}`;
		else parts.stem = `_${parts.stem}`;
	}
	return parts;
}

/**
 * Get a path that no other file or folder has.
 * @param parts The path the file would like to have
 * @param code The code of its address
 * @param takenKeys What is taken, by getNameKey
 * @return That path when it is free. Otherwise with the code after its name, and a number too if even that is taken
 */
function getFreePath({ folder, stem, ending }: PathParts, code: string, takenKeys: ReadonlySet<string>): string {
	let path = folder + stem + ending;
	// It ends: there are only so many paths taken, and every number gives another one.
	for (let count = 1; takenKeys.has(getNameKey(path)); count++) {
		path = `${folder}${stem}-${code}${count > 1 ? `-${count}` : ""}${ending}`;
	}
	return path;
}

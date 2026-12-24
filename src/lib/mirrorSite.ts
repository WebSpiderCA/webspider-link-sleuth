import type { IncomingMessage, ServerResponse } from "node:http";

import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { makeMissingError, sendFile } from "./fileSender";
import { sendBody } from "./httpReplies";
import { MANIFEST_NAME } from "./mirrorFolder";
import { getErrorCode } from "./safeFile";
import { isRecord } from "./typeGuards";

/** What `mirror.json` says of the copy's files. */
type SiteFiles = {
	/** Which `mirror.json` this is from: its number on the disk, its time and its size. */
	version: string;
	/** The type of each file, by its path in the folder. */
	types: Map<string, string>;
	/** The page to open first, or null when the copy has no page. */
	home: string | null;
};

const HTML_TYPE = "text/html";
/** What a browser does nothing with but save it. */
const UNKNOWN_TYPE = "application/octet-stream";
/** A media type, and nothing that could end the header. It came from the mirrored site. */
const TYPE_PATTERN = /^[\w.+-]+\/[\w.+-]+$/;
/** What stands between two "/" in a path without being the name of a file or folder. */
const NO_NAMES: ReadonlySet<string> = new Set(["", ".", ".."]);
/** The copy may only be shown in a frame of its own. What its pages may do otherwise is up to them. */
const SITE_HEADERS = { "Content-Security-Policy": "frame-ancestors 'self'" };

/**
 * MirrorSite serves one mirrored site: the files that `mirror.json` lists, and nothing else that is in the folder.
 */
export class MirrorSite {
	private folder: string;
	private files: SiteFiles | null;

	/**
	 * Create the site. Its `mirror.json` is read when it is first asked for something.
	 * @param folder The mirror's folder
	 */
	public constructor(folder: string) {
		this.folder = folder;
		this.files = null;
	}

	/**
	 * Answer a request. The top of the site leads to the copy's first page.
	 * @param request The request
	 * @param response The answer
	 * @param path The path that was asked for, decoded and without its first "/"
	 * @return A promise that resolves when the answer is sent. It rejects when there is no such file
	 */
	public async handle(request: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
		const { types, home } = await this.getFiles();
		if (path === "" && home !== null) {
			const location = `/${home.split("/").map(encodeURIComponent).join("/")}`;
			sendBody(response, 302, "", { Location: location });
			return;
		}
		const type = types.get(path);
		if (type === undefined) throw makeMissingError();
		await sendFile(request, response, this.folder, path, { ...SITE_HEADERS, "Content-Type": type });
	}

	/**
	 * Get the copy's files. A mirror that was brought up to date meanwhile has a new `mirror.json`.
	 * @return A promise that resolves to them. It rejects when there is no `mirror.json`, or it can't be read
	 */
	private async getFiles(): Promise<SiteFiles> {
		const path = join(this.folder, MANIFEST_NAME);
		try {
			// A new one is another file, even when it is as long and came within the same moment.
			const { ino, mtimeNs, size } = await stat(path, { bigint: true });
			const version = `${ino}:${mtimeNs}:${size}`;
			if (this.files?.version === version) return this.files;
			this.files = { version, ...readSiteFiles(JSON.parse(await readFile(path, "utf8"))) };
			return this.files;
		} catch (err) {
			throw getErrorCode(err) === "ENOENT" ? makeMissingError() : err;
		}
	}
}

/**
 * Read which files a copy has.
 * @param manifest What `mirror.json` holds
 * @return The files' types, and the first page: that of the start address, or else any
 */
function readSiteFiles(manifest: unknown): Omit<SiteFiles, "version"> {
	const { entries, startUrls } = isRecord(manifest) ? manifest : {};
	const start: unknown = Array.isArray(startUrls) ? startUrls[0] : undefined;
	const types = new Map<string, string>();
	let startPage: string | null = null;
	let firstPage: string | null = null;
	for (const entry of Array.isArray(entries) ? (entries as unknown[]) : []) {
		if (!isRecord(entry) || typeof entry.relPath !== "string" || !isPlainPath(entry.relPath)) continue;
		const { relPath, contentType, kind, url, redirectedFrom } = entry;
		const isPage = kind === "page";
		types.set(relPath, getSafeType(contentType, isPage));
		if (isPage) firstPage ??= relPath;
		if (url === start || (Array.isArray(redirectedFrom) && redirectedFrom.includes(start))) startPage ??= relPath;
	}
	return { types, home: startPage ?? firstPage };
}

/**
 * Check that a path is one that a mirror writes: names with "/" between them. Another one can come from a `mirror.json`
 * that somebody else made. As the first page, "/other.site/x" would lead to that website, and ".." back to the top
 * without an end.
 * @param relPath The path
 * @return True when no name in it is empty, "." or ".."
 */
function isPlainPath(relPath: string): boolean {
	return relPath.split("/").every((name) => !NO_NAMES.has(name));
}

/**
 * Get the type to send a file with. Without a character set: a saved text says so itself.
 * @param type What the mirrored site said
 * @param isPage Whether it was saved as a page
 * @return A type that can be a header
 */
function getSafeType(type: unknown, isPage: boolean): string {
	if (typeof type === "string" && TYPE_PATTERN.test(type)) return type;
	return isPage ? HTML_TYPE : UNKNOWN_TYPE;
}

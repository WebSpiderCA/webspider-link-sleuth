import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";

import { open, realpath } from "node:fs/promises";
import { relative, sep } from "node:path";
import { pipeline } from "node:stream/promises";

import { AppError, COMMON_HEADERS, endUnreadConnection } from "./httpReplies";
import { resolveInside } from "./paths";
import { getErrorCode } from "./safeFile";

/** One range of bytes. A request for several gets the whole file, which the standard allows. */
const RANGE_PATTERN = /^bytes=(\d*)-(\d*)$/;
/** What says that a file isn't there. The last three are about names that no file can have. */
const MISSING_CODES: ReadonlySet<string> = new Set([
	"ENOENT",
	"ENOTDIR",
	"ENAMETOOLONG",
	"EINVAL",
	"ERR_INVALID_ARG_VALUE",
]);

/** The first and the last byte to send. */
type ByteRange = { start: number; end: number };

/**
 * Send a file from a folder. Nothing outside the folder is ever sent, whatever the path says and wherever a link in the
 * folder leads.
 * @param request The request. Its `Range` is followed, so that a video can be wound
 * @param response The answer
 * @param folder The folder
 * @param relPath The file's path in it, with "/" between names
 * @param headers The file's type, and what else it needs
 * @return A promise that resolves when it is sent, or the reader has gone. It rejects when there is no such file
 */
export async function sendFile(
	request: IncomingMessage,
	response: ServerResponse,
	folder: string,
	relPath: string,
	headers: OutgoingHttpHeaders,
): Promise<void> {
	const path = await findFile(folder, relPath);
	const file = await open(path, "r");
	try {
		const stats = await file.stat();
		if (!stats.isFile()) throw makeMissingError();
		const range = parseRange(request.headers.range, stats.size);
		endUnreadConnection(response);
		const allHeaders = { ...COMMON_HEADERS, "Accept-Ranges": "bytes", ...headers };
		if (range === "none") {
			response.writeHead(416, { ...allHeaders, "Content-Range": `bytes */${stats.size}`, "Content-Length": 0 });
			response.end();
			return;
		}
		const { start, end } = range ?? { start: 0, end: stats.size - 1 };
		response.writeHead(range ? 206 : 200, {
			...allHeaders,
			"Content-Length": end - start + 1,
			...(range && { "Content-Range": `bytes ${start}-${end}/${stats.size}` }),
		});
		if (stats.size === 0) {
			response.end();
			return;
		}
		await pipeline(file.createReadStream({ start, end, autoClose: false }), response);
	} catch (err) {
		// A browser that has seen enough of a video closes the connection.
		if (getErrorCode(err) !== "ERR_STREAM_PREMATURE_CLOSE") throw err;
	} finally {
		await file.close();
	}
}

/**
 * Find a file in a folder, with every link followed.
 * @param folder The folder
 * @param relPath The path in it
 * @return A promise that resolves to its full path. It rejects when it isn't there, or a link leads out of the folder
 */
async function findFile(folder: string, relPath: string): Promise<string> {
	try {
		const root = await realpath(folder);
		const path = await realpath(getPathInside(root, relPath));
		// No job makes a link that leads out of its folder, but somebody else can.
		return getPathInside(root, relative(root, path).replaceAll(sep, "/"));
	} catch (err) {
		throw MISSING_CODES.has(getErrorCode(err)) ? makeMissingError() : err;
	}
}

/**
 * Get a path in a folder.
 * @param root The folder
 * @param relPath The path in it
 * @return The full path. It throws when it leads out of the folder: that is no file here
 */
function getPathInside(root: string, relPath: string): string {
	try {
		return resolveInside(root, relPath);
	} catch {
		throw makeMissingError();
	}
}

/**
 * Read which bytes a request wants.
 * @param header The `Range` header
 * @param size The file's size
 * @return The bytes, null for the whole file, or "none" when the file has none of them
 */
function parseRange(header: string | undefined, size: number): ByteRange | "none" | null {
	const [, first = "", last = ""] = RANGE_PATTERN.exec(header ?? "") ?? [];
	if (first === "" && last === "") return null;
	// Without a first byte, the last one says how many to send from the end.
	const start = first === "" ? Math.max(0, size - Number(last)) : Number(first);
	const end = first === "" || last === "" ? size - 1 : Math.min(Number(last), size - 1);
	// "bytes=9-5" is no range at all.
	if (first !== "" && last !== "" && Number(first) > Number(last)) return null;
	return start > end ? "none" : { start, end };
}

/** Say that there is no such file. */
export function makeMissingError(): AppError {
	return new AppError("not-found", "This file isn't there. It may have been moved or deleted since.");
}

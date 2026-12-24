import type { IncomingMessage, ServerResponse } from "node:http";

import { readdir, readFile } from "node:fs/promises";
import { extname, join } from "node:path";

import { getErrorMessage } from "./errors";
import { AppError, sendBody } from "./httpReplies";

/** A file of the page, ready to send. */
type PageFile = { type: string; body: Buffer };
/** The page's files by their paths. A request can get these and nothing else: no path from it reaches the disk. */
export type PageFiles = ReadonlyMap<string, PageFile>;

/** The page's own files, by their paths. `scripts/bundles.ts` makes them. */
const PAGE_FILES: Readonly<Record<string, { name: string; type: string }>> = {
	"/": { name: "index.html", type: "text/html; charset=utf-8" },
	"/app.css": { name: "app.css", type: "text/css; charset=utf-8" },
	"/app.js": { name: "app.js", type: "text/javascript; charset=utf-8" },
};
/** The pictures' types, by their endings. */
const ASSET_TYPES: ReadonlyMap<string, string> = new Map([
	[".svg", "image/svg+xml"],
	[".png", "image/png"],
	[".ico", "image/x-icon"],
]);
/** The folder of the pictures, in the page's. */
const ASSETS_NAME = "assets";
const FAVICON_NAME = "favicon.ico";

/** What the page may do: load its own files and talk to its own server. Text can't become HTML in it by mistake. */
const PAGE_POLICY = [
	"default-src 'none'",
	"script-src 'self'",
	"style-src 'self'",
	"img-src 'self' data:",
	"font-src 'self'",
	"connect-src 'self'",
	"base-uri 'none'",
	"form-action 'none'",
	"frame-ancestors 'none'",
	"require-trusted-types-for 'script'",
	"trusted-types 'none'",
].join("; ");
const PAGE_HEADERS: Readonly<Record<string, string>> = {
	"Content-Security-Policy": PAGE_POLICY,
	"X-Frame-Options": "DENY",
	// A window that was opened from here can't reach back, and other sites can't load these files.
	"Cross-Origin-Opener-Policy": "same-origin",
	"Cross-Origin-Resource-Policy": "same-origin",
};

/**
 * Read the page's files into memory.
 * @param pageDir The folder they were built in
 * @return A promise that resolves to them. It rejects when one is missing: the app isn't installed properly then
 */
export async function loadPageFiles(pageDir: string): Promise<PageFiles> {
	const files = new Map<string, PageFile>();
	try {
		for (const [path, { name, type }] of Object.entries(PAGE_FILES)) {
			files.set(path, { type, body: await readFile(join(pageDir, name)) });
		}
		for (const name of await readdir(join(pageDir, ASSETS_NAME))) {
			const type = ASSET_TYPES.get(extname(name));
			if (type) files.set(`/${ASSETS_NAME}/${name}`, { type, body: await readFile(join(pageDir, ASSETS_NAME, name)) });
		}
	} catch (err) {
		throw new Error(`The app's page can't be read: ${getErrorMessage(err)}. Install the program again.`, {
			cause: err,
		});
	}
	// Browsers ask for it by themselves.
	const favicon = files.get(`/${ASSETS_NAME}/${FAVICON_NAME}`);
	if (favicon) files.set(`/${FAVICON_NAME}`, favicon);
	return files;
}

/**
 * Send a file of the page.
 * @param request The request, which `checkSource` has let through
 * @param response The answer
 * @param path The path that was asked for
 * @param files The page's files
 */
export function sendPageFile(request: IncomingMessage, response: ServerResponse, path: string, files: PageFiles): void {
	const file = files.get(path);
	if (!file) throw new AppError("not-found", "There is nothing at this address.");
	if (request.method !== "GET") throw new AppError("wrong-method", "This address can only be read.");
	sendBody(response, 200, file.body, { ...PAGE_HEADERS, "Content-Type": file.type });
}

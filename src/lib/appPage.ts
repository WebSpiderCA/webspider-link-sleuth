import type { IncomingMessage, ServerResponse } from "node:http";

import { readdir, readFile } from "node:fs/promises";
import { extname, join } from "node:path";

import { APP_NAME } from "./appInfo";
import { escapeHtml } from "./escape";
import { AppError, sendBody } from "./httpReplies";
import { getErrorCode } from "./safeFile";

/** A file of the page, ready to send. */
type PageFile = { type: string; body: Buffer };
/** The page's files by their paths. A request can get these and nothing else: no path from it reaches the disk. */
export type PageFiles = ReadonlyMap<string, PageFile>;

/** Where the page's files are. */
type PageFolders = {
	/** Has `index.html`, `app.css` and `app.js`. */
	pageDir: string;
	/** The pictures. */
	assetsDir: string;
};

const HTML_TYPE = "text/html; charset=utf-8";
const SCRIPT_TYPE = "text/javascript; charset=utf-8";
/** The page's own files, by their paths. */
const PAGE_FILES: Readonly<Record<string, { name: string; type: string }>> = {
	"/": { name: "index.html", type: HTML_TYPE },
	"/app.css": { name: "app.css", type: "text/css; charset=utf-8" },
	"/app.js": { name: "app.js", type: SCRIPT_TYPE },
};
/** The pictures' types, by their endings. */
const ASSET_TYPES: ReadonlyMap<string, string> = new Map([
	[".svg", "image/svg+xml"],
	[".png", "image/png"],
	[".ico", "image/x-icon"],
]);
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
 * @param folders Where they are
 * @return A promise that resolves to them. Without an `index.html`, there is a small page of this module's own
 */
export async function loadPageFiles({ pageDir, assetsDir }: PageFolders): Promise<PageFiles> {
	const files = new Map<string, PageFile>();
	for (const [path, { name, type }] of Object.entries(PAGE_FILES)) {
		const body = await readFileIfThere(join(pageDir, name));
		if (body) files.set(path, { type, body });
	}
	if (!files.has("/")) {
		files.set("/", { type: HTML_TYPE, body: Buffer.from(getPlaceholder()) });
		files.set("/app.js", { type: SCRIPT_TYPE, body: Buffer.from(`(${runPlaceholder.toString()})();`) });
	}
	for (const name of await readdir(assetsDir)) {
		const type = ASSET_TYPES.get(extname(name));
		if (type) files.set(`/assets/${name}`, { type, body: await readFile(join(assetsDir, name)) });
	}
	// Browsers ask for it by themselves.
	const favicon = files.get(`/assets/${FAVICON_NAME}`);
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

/**
 * Read a file that may be missing.
 * @param path The file
 * @return A promise that resolves to its content, or to null when it isn't there
 */
async function readFileIfThere(path: string): Promise<Buffer | null> {
	try {
		return await readFile(path);
	} catch (err) {
		if (getErrorCode(err) === "ENOENT") return null;
		throw err;
	}
}

/** Get the page that is shown until the app has its own. */
function getPlaceholder(): string {
	const name = escapeHtml(APP_NAME);
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${name}</title>
<script src="/app.js" defer></script>
</head>
<body>
<h1>${name}</h1>
<p id="status">Connecting…</p>
</body>
</html>
`;
}

/** Get the session's secret, and show what the server says. Runs in the page, so it can use nothing outside itself. */
function runPlaceholder(): void {
	const secretName = "webspider-secret";
	const show = (text: string): void => {
		const status = document.getElementById("status");
		if (status) status.textContent = text;
	};
	const connect = async (): Promise<void> => {
		const code = /^#start=(.+)$/.exec(location.hash)?.[1];
		if (code) {
			history.replaceState(null, "", "/");
			const body = JSON.stringify({ code });
			const reply = await fetch("/api/session", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body,
			});
			if (reply.ok) sessionStorage.setItem(secretName, ((await reply.json()) as { secret: string }).secret);
		}
		const headers = { Authorization: `Bearer ${sessionStorage.getItem(secretName) ?? ""}` };
		const reply = await fetch("/api/jobs", { headers });
		if (!reply.ok) {
			sessionStorage.removeItem(secretName);
			show("This page isn't connected. Open the app again from where you started it.");
			return;
		}
		const { jobs } = (await reply.json()) as { jobs: unknown[] };
		show(`The app is running. Jobs: ${jobs.length}.`);
	};
	connect().catch(() => show("The app doesn't answer. Start it again."));
}

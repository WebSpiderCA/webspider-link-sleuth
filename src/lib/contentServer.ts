import type { JobMode, ResultLinks } from "../types/app";
import type { Logger } from "../types/logger";
import type { LocalServer } from "./localServer";
import type { IncomingMessage, ServerResponse } from "node:http";

import { randomBytes } from "node:crypto";
import { extname } from "node:path";

import { getErrorMessage } from "./errors";
import { makeMissingError, sendFile } from "./fileSender";
import { AppError, endConnection, sendBody } from "./httpReplies";
import { startLocalServer } from "./localServer";
import { MirrorSite } from "./mirrorSite";
import { REPORT_FILE_NAMES } from "./reportWriter";
import { getHeader, parseTarget } from "./requestGuard";

/** What a job has to show. */
type Content = { mode: JobMode; folder: string; fileNames: readonly string[]; hasPage: boolean };

/** One job's results, at a name of their own. */
type Site = {
	jobId: string;
	handle: (request: IncomingMessage, response: ServerResponse, path: string) => Promise<void>;
};

/** The part of a site's name that nobody can guess: 128 random bits. */
const NAME_BYTES = 16;
/** Browsers take every name that ends like this to this computer, and for a website of its own. */
const NAME_ENDING = ".localhost";

/** The types of a report's other files. They are saved, not shown: their text comes from crawled pages. */
const FILE_TYPES: ReadonlyMap<string, string> = new Map([
	[".json", "application/json"],
	[".csv", "text/csv; charset=utf-8"],
	[".txt", "text/plain; charset=utf-8"],
	[".xml", "application/xml"],
]);
/**
 * What `report.html` may do. The file has a stricter policy of its own, with the hashes of its script and styles. This one
 * is for when somebody has put another file in its place: it can't load or send anything.
 */
const REPORT_POLICY = [
	"default-src 'none'",
	"script-src 'unsafe-inline'",
	"style-src 'unsafe-inline'",
	"img-src data:",
	"base-uri 'none'",
	"form-action 'none'",
	"frame-ancestors 'none'",
].join("; ");

/**
 * ContentServer shows reports and mirrored sites. All that comes from a crawl is served here and never by the app's own
 * server: this one has no commands and no secret, and each job has an origin of its own.
 */
export class ContentServer {
	private logger: Logger;
	private server: LocalServer | null;
	/** By the name in their addresses. */
	private sites: Map<string, Site>;

	/**
	 * Create the server. `start` makes it listen.
	 * @param logger Gets what goes wrong
	 */
	public constructor(logger: Logger) {
		this.logger = logger;
		this.server = null;
		this.sites = new Map<string, Site>();
	}

	/**
	 * Start listening on a free port.
	 * @return A promise that resolves when the sites can be opened
	 */
	public async start(): Promise<void> {
		this.server = await startLocalServer((request, response) => void this.handleRequest(request, response), 0);
	}

	/**
	 * Stop, and end every connection.
	 * @return A promise that resolves when that is done
	 */
	public async close(): Promise<void> {
		this.sites.clear();
		await this.server?.close();
	}

	/**
	 * Make a job's results reachable.
	 * @param jobId The job
	 * @param content What there is to show
	 * @return The addresses. They work until `removeSite` or `close`
	 */
	public addSite(jobId: string, { mode, folder, fileNames, hasPage }: Content): ResultLinks {
		this.removeSite(jobId);
		const name = randomBytes(NAME_BYTES).toString("hex") + NAME_ENDING;
		const address = `http://${this.getHost(name)}/`;
		if (mode === "mirror") {
			const site = new MirrorSite(folder);
			this.sites.set(name, { jobId, handle: (request, response, path) => site.handle(request, response, path) });
			return { main: hasPage ? address : null, files: [] };
		}
		this.sites.set(name, {
			jobId,
			handle: (request, response, path) => sendReportFile(request, response, folder, fileNames, path),
		});
		const others = fileNames.filter((fileName) => fileName !== REPORT_FILE_NAMES.html);
		return {
			main: address + REPORT_FILE_NAMES.html,
			files: others.map((fileName) => ({ name: fileName, url: address + encodeURIComponent(fileName) })),
		};
	}

	/** Make a job's results unreachable. */
	public removeSite(jobId: string): void {
		for (const [name, site] of this.sites) {
			if (site.jobId === jobId) this.sites.delete(name);
		}
	}

	/**
	 * Answer a request.
	 * @param request The request
	 * @param response The answer
	 * @return A promise that resolves when the answer is sent. It never rejects
	 */
	private async handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
		try {
			const site = this.findSite(request);
			if (request.method !== "GET") throw new AppError("wrong-method", "This address can only be read.");
			await site.handle(request, response, decodePath(parseTarget(request).path));
		} catch (err) {
			if (!(err instanceof AppError)) this.logger.error(`ERROR: A result can't be shown: ${getErrorMessage(err)}`);
			if (response.headersSent) {
				// Cut off, so that nobody takes it for whole.
				response.destroy();
				return;
			}
			const [status, text] =
				err instanceof AppError ? [err.getStatus(), err.message] : [500, "This file can't be read."];
			endConnection(response);
			sendBody(response, status, text, { "Content-Type": "text/plain; charset=utf-8" });
		}
	}

	/**
	 * Find the site a request is for.
	 * @param request The request
	 * @return The site. It throws when there is none with that name, or the request comes from another website
	 */
	private findSite(request: IncomingMessage): Site {
		const host = getHeader(request, "host") ?? "";
		const name = host.slice(0, host.lastIndexOf(":"));
		const site = this.sites.get(name);
		const origin = getHeader(request, "origin");
		if (!site || host !== this.getHost(name) || (origin !== null && origin !== `http://${host}`)) {
			throw new AppError("forbidden", "There is nothing at this address. Open the result from the app.");
		}
		return site;
	}

	/** Get a name with this server's port. */
	private getHost(name: string): string {
		return `${name}:${this.server?.port ?? 0}`;
	}
}

/**
 * Send a file of a report.
 * @param request The request
 * @param response The answer
 * @param folder The report's folder
 * @param fileNames The report's files. Nothing else in the folder is sent
 * @param name The file that was asked for
 * @return A promise that resolves when it is sent. It rejects when it isn't one of them, or is gone
 */
async function sendReportFile(
	request: IncomingMessage,
	response: ServerResponse,
	folder: string,
	fileNames: readonly string[],
	name: string,
): Promise<void> {
	if (!fileNames.includes(name)) throw makeMissingError();
	const headers =
		name === REPORT_FILE_NAMES.html
			? { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": REPORT_POLICY }
			: {
					"Content-Type": FILE_TYPES.get(extname(name)) ?? "application/octet-stream",
					"Content-Disposition": "attachment",
				};
	await sendFile(request, response, folder, name, headers);
}

/**
 * Decode a path.
 * @param path The path as it was asked for
 * @return The path without its first "/". It throws when it can't be decoded: no file has such an address
 */
function decodePath(path: string): string {
	try {
		return decodeURIComponent(path.slice(1));
	} catch {
		throw makeMissingError();
	}
}

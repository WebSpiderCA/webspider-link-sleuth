import type { IncomingMessage } from "node:http";

import { AppError, MAX_BODY_BYTES } from "./httpReplies";

/** Where a request goes. */
export type RequestTarget = { path: string; query: URLSearchParams };

/** A path as browsers send it: no white space, no control characters, and nothing outside ASCII. */
const TARGET_PATTERN = /^\/(?!\/)[\x21-\x7e]*$/;
const JSON_TYPE_PATTERN = /^application\/json(?: *; *charset="?utf-8"?)?$/i;
const BEARER_PATTERN = /^Bearer ([\w-]+)$/;
/** What a browser says about a request of the page itself, and about an address that the user opened. */
const OWN_FETCH_SITES: ReadonlySet<string> = new Set(["same-origin", "none"]);

/**
 * Read where a request goes. Not with `URL`: it would take a host from "//host/path".
 * @param request The request
 * @return The path, still percent-encoded, and the query. It throws when it isn't a path of this server
 */
export function parseTarget(request: IncomingMessage): RequestTarget {
	const target = request.url ?? "";
	if (!TARGET_PATTERN.test(target)) throw new AppError("bad-request", "The address isn't valid.");
	const queryIndex = target.indexOf("?");
	const path = queryIndex < 0 ? target : target.slice(0, queryIndex);
	return { path, query: new URLSearchParams(queryIndex < 0 ? "" : target.slice(queryIndex)) };
}

/**
 * Get a header that may come only once.
 * @param request The request
 * @param name Its name in lower case
 * @return Its value, or null when it isn't there. It throws when it is there twice: which one counts would be a guess
 */
export function getHeader(request: IncomingMessage, name: string): string | null {
	const values = request.headersDistinct[name] ?? [];
	if (values.length > 1) throw new AppError("bad-request", `The request has more than one "${name}" header.`);
	return values[0] ?? null;
}

/**
 * Check that a request is for the app's own address, and doesn't come from another website. A name that somebody else
 * made lead to this computer (DNS rebinding) is in `Host`; the site a script runs on is in `Origin`.
 * @param request The request. It throws when it must not be answered
 * @param host The app's own host and port
 * @param isNavigation Whether another site may lead here with a link, as to the page itself
 */
export function checkSource(request: IncomingMessage, host: string, isNavigation = false): void {
	const origin = getHeader(request, "origin");
	const fetchSite = getHeader(request, "sec-fetch-site");
	const isOwn =
		getHeader(request, "host") === host &&
		(origin === null || origin === `http://${host}`) &&
		(isNavigation || fetchSite === null || OWN_FETCH_SITES.has(fetchSite));
	if (!isOwn) throw new AppError("forbidden", "This address only answers the app itself.");
}

/**
 * Check a command before its body is read.
 * @param request The request, which `checkSource` has let through. It throws when it isn't a command of the page's
 */
export function checkCommand(request: IncomingMessage): void {
	// Browsers send it with every POST.
	if (getHeader(request, "origin") === null) {
		throw new AppError("forbidden", "The command doesn't say where it comes from.");
	}
	if (!JSON_TYPE_PATTERN.test(getHeader(request, "content-type") ?? "")) {
		throw new AppError("wrong-type", "A command must be JSON.");
	}
	// Node reads no more than this, so a body can't be longer than it says.
	const length = getHeader(request, "content-length");
	if (length === null) throw new AppError("bad-request", "The command doesn't say how long it is.");
	if (Number(length) > MAX_BODY_BYTES) throw new AppError("too-large", "The command is too large.");
}

/** Get the secret a request came with, or "" when it has none. */
export function getBearer(request: IncomingMessage): string {
	return BEARER_PATTERN.exec(getHeader(request, "authorization") ?? "")?.[1] ?? "";
}

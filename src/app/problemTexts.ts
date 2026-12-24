import type { MirrorSkipReason } from "../types/mirror";

/** What the server says when an answer has nothing but a number. */
const HTTP_PROBLEM_PATTERN = /^HTTP (\d{3})$/;
/** Answers that people meet, in words. */
const HTTP_TEXTS: Readonly<Record<string, string>> = {
	401: "The site asks for a password",
	403: "The site doesn't let the checker in",
	404: "Page not found",
	410: "The page was removed for good",
	429: "The site says there were too many requests",
	451: "Not available for legal reasons",
	999: "The site doesn't let the checker in",
};
const SERVER_ERROR_TEXT = "The site has an error of its own";
const OTHER_ERROR_TEXT = "The site refused the request";
const FIRST_SERVER_ERROR = 500;
const LAST_SERVER_ERROR = 599;

/** Why a copy left something out. */
const SKIP_TEXTS: Readonly<Record<MirrorSkipReason, string>> = {
	"robots.txt": "The site's robots.txt asks crawlers to stay away",
	"robots-unreachable": "The site's robots.txt couldn't be read",
	excluded: "Left out by your address settings",
	external: "On another website",
	"file-type": "Left out by your file type settings",
	"no-parent": "Outside the start address's folder",
	depth: "More clicks away than you allowed",
	"max-urls": "The limit for addresses was reached",
	"max-size": "Larger than the largest file you allowed",
	"max-total-size": "The limit for the whole copy was reached",
	stopped: "Stopped before its turn",
};

/**
 * Say what is wrong with an address in ordinary words.
 * @param problem What the server says, such as "HTTP 404"
 * @return Such as "Page not found (404)". Other texts stay as they are: they are sentences already
 */
export function describeProblem(problem: string): string {
	const code = HTTP_PROBLEM_PATTERN.exec(problem)?.[1];
	if (code === undefined) return problem || "It didn't work";
	const isServerError = Number(code) >= FIRST_SERVER_ERROR && Number(code) <= LAST_SERVER_ERROR;
	const text = HTTP_TEXTS[code] ?? (isServerError ? SERVER_ERROR_TEXT : OTHER_ERROR_TEXT);
	return `${text} (${code})`;
}

/** Say why a copy left something out. A reason that this page doesn't know is shown as it is. */
export function describeSkipReason(reason: MirrorSkipReason): string {
	return (SKIP_TEXTS as Record<string, string>)[reason] ?? reason;
}

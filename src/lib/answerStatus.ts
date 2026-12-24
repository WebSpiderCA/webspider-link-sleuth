import type { Answer } from "../types/crawl";
import type { UrlStatus } from "../types/report";

/** The first status that is an error (RFC 9110, section 15). */
const HTTP_ERROR_MIN = 400;

/**
 * Answers that are about who asks, not about the page: log in, forbidden, too many requests, not in this country. 999
 * is LinkedIn's own for programs.
 */
const BLOCKING_STATUSES: ReadonlySet<number> = new Set([401, 403, 429, 451, 999]);

/** The headers with which services say that their answer is a test for people instead of the page. */
const CHALLENGE_HEADERS: ReadonlyArray<{ name: string; values: readonly string[]; service: string }> = [
	{ name: "cf-mitigated", values: ["challenge"], service: "Cloudflare" },
	{ name: "x-amzn-waf-action", values: ["challenge", "captcha"], service: "AWS WAF" },
	{ name: "x-vercel-mitigated", values: ["challenge", "deny"], service: "Vercel" },
];

/** What an answer means for the address. The error is null only when it works. */
export type Verdict = { status: Extract<UrlStatus, "ok" | "broken" | "blocked">; error: string | null };

/**
 * Judge whether an address works by its last answer.
 * @param answer What came back
 * @return "ok", "broken", or "blocked" when the site turned the checker away, with the reason in a few words
 */
export function judgeAnswer({ status, headers, error }: Pick<Answer, "status" | "headers" | "error">): Verdict {
	if (error !== null || status === null) return { status: "broken", error: error ?? "No answer" };
	const service = findChallenge(headers);
	if (service)
		return { status: "blocked", error: `HTTP ${status}, a test for people instead of the page (${service})` };
	if (status < HTTP_ERROR_MIN) return { status: "ok", error: null };
	return { status: BLOCKING_STATUSES.has(status) ? "blocked" : "broken", error: `HTTP ${status}` };
}

/**
 * Find the service whose test for people an answer is.
 * @param headers The answer's headers
 * @return The service's name, or null when it isn't one as far as the headers tell
 */
export function findChallenge(headers: Readonly<Record<string, string>>): string | null {
	const challenge = CHALLENGE_HEADERS.find(({ name, values }) => values.includes((headers[name] ?? "").toLowerCase()));
	return challenge?.service ?? null;
}

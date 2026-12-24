import type { Answer } from "../types/crawl";
import type { CheckedUrl, CheckMethod, UrlKind } from "../types/report";
import type { RobotsDecision } from "../types/robots";

import { judgeAnswer } from "./answerStatus";
import { isNoindex } from "./pageIndexing";

/** What is read for links. */
const HTML_TYPES: ReadonlySet<string> = new Set(["text/html", "application/xhtml+xml"]);
/** The header that can keep a page out of search engines. */
const ROBOTS_HEADER = "x-robots-tag";

/** The result of an address: everything in its record but how it was found. */
export type CheckResult = Omit<CheckedUrl, "url" | "kind" | "depth" | "referrers" | "referrerCount"> & {
	/** Only when the answer shows that it is another kind than its address looked like. */
	kind?: UrlKind;
};

/** A result that says nothing yet. */
const NO_RESULT: CheckResult = {
	status: "unchecked",
	httpStatus: null,
	contentType: "",
	title: "",
	finalUrl: null,
	redirects: [],
	error: null,
	reason: null,
	method: null,
	durationMs: null,
	size: null,
	crawl: null,
	crawlError: null,
	noindex: false,
	canonicalUrl: null,
};

/**
 * Make a result.
 * @param result What is known. The rest is empty
 * @return The whole result
 */
export function makeResult(result: Partial<CheckResult>): CheckResult {
	return { ...NO_RESULT, ...result };
}

/**
 * Get the result of an address whose site's robots.txt doesn't let us open it.
 * @param decision What robots.txt says
 * @param hasAnswered Whether the address itself has answered already, because another one led to it
 * @return Skipped, or broken when the site didn't answer at all
 */
export function getRefusedResult(
	decision: Extract<RobotsDecision, { isAllowed: false }>,
	hasAnswered = false,
): CheckResult {
	if (decision.reason === "rule") return makeResult({ status: "skipped", reason: "robots.txt" });
	const { status, error } = decision;
	if (status === null && !hasAnswered) return makeResult({ status: "broken", error });
	return makeResult({ status: "skipped", reason: "robots-unreachable", error });
}

/**
 * Get the result of an address that led to another one.
 * @param answer What came of it
 * @param method How it was checked
 * @return "redirect" when where it leads works
 */
export function getRedirectResult(answer: Answer, method: CheckMethod): CheckResult {
	const { status, error } = judgeAnswer(answer);
	return makeResult({
		status: status === "ok" ? "redirect" : status,
		httpStatus: answer.status,
		contentType: answer.contentType,
		finalUrl: answer.finalUrl,
		redirects: answer.redirects,
		error,
		method,
		durationMs: answer.durationMs,
	});
}

/**
 * Get the result of the address that answered.
 * @param answer Its answer
 * @param method How it was checked
 * @return The result, without what only reading the page tells
 */
export function getAnswerResult(answer: Answer, method: CheckMethod): CheckResult {
	const { headers } = answer;
	const { status, error } = judgeAnswer(answer);
	const size = Number(headers["content-length"] || NaN);
	return makeResult({
		status,
		httpStatus: answer.status,
		contentType: answer.contentType,
		error,
		method,
		durationMs: answer.durationMs,
		size: Number.isSafeInteger(size) ? size : null,
		noindex: isNoindex(headers[ROBOTS_HEADER] ?? ""),
	});
}

/**
 * Check whether a content type is that of a page whose links can be read.
 * @param contentType The type, in lower case without parameters
 * @return True for HTML
 */
export function isHtmlType(contentType: string): boolean {
	return HTML_TYPES.has(contentType);
}

/**
 * Check whether an answer is a page whose links can be read.
 * @param answer The answer
 * @return True when it works and is HTML
 */
export function isHtmlAnswer(answer: Pick<Answer, "status" | "headers" | "error" | "contentType">): boolean {
	return isHtmlType(answer.contentType) && judgeAnswer(answer).status === "ok";
}

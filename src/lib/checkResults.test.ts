import type { Answer } from "../types/crawl";

import { describe, expect, it } from "vitest";

import { getAnswerResult, getRedirectResult, getRefusedResult, isHtmlAnswer } from "./checkResults";

/** Make an answer: a page that works. */
function makeAnswer(changes: Partial<Answer> = {}): Answer {
	return {
		finalUrl: "https://site.test/b",
		status: 200,
		headers: {},
		contentType: "text/html",
		redirects: [{ url: "https://site.test/a", status: 301 }],
		error: null,
		durationMs: 12,
		...changes,
	};
}

describe("getAnswerResult", () => {
	it("describes the address that answered, without the way there", () => {
		const headers = { "content-length": "120", "x-robots-tag": "noindex" };

		expect(getAnswerResult(makeAnswer({ headers }), "request")).toMatchObject({
			status: "ok",
			httpStatus: 200,
			contentType: "text/html",
			method: "request",
			durationMs: 12,
			size: 120,
			noindex: true,
			finalUrl: null,
			redirects: [],
			error: null,
		});
	});

	it.each([
		[{ "content-length": "0" }, 0],
		[{}, null],
		[{ "content-length": "" }, null],
		[{ "content-length": "12, 12" }, null],
	])("reads the size %j as %s", (headers, size) => {
		expect(getAnswerResult(makeAnswer({ headers: headers as Record<string, string> }), "request").size).toBe(size);
	});
});

describe("getRedirectResult", () => {
	it.each([
		[200, "redirect", null],
		[404, "broken", "HTTP 404"],
		[403, "blocked", "HTTP 403"],
	])("takes one that ends at %d for %s", (status, expected, error) => {
		const answer = makeAnswer({ status });

		expect(getRedirectResult(answer, "browser")).toMatchObject({
			status: expected,
			error,
			finalUrl: answer.finalUrl,
			redirects: answer.redirects,
		});
	});
});

describe("getRefusedResult", () => {
	it("tells a rule, a file that can't be read, and a site that isn't there apart", () => {
		const reason = "unreachable";

		expect(getRefusedResult({ isAllowed: false, reason: "rule" })).toMatchObject({
			status: "skipped",
			reason: "robots.txt",
			error: null,
		});
		expect(getRefusedResult({ isAllowed: false, reason, status: 503, error: "HTTP 503" })).toMatchObject({
			status: "skipped",
			reason: "robots-unreachable",
			error: "HTTP 503",
		});
		expect(getRefusedResult({ isAllowed: false, reason, status: null, error: "refused" })).toMatchObject({
			status: "broken",
			reason: null,
			error: "refused",
		});
		// The site isn't gone: it has answered another request.
		expect(getRefusedResult({ isAllowed: false, reason, status: null, error: "refused" }, true)).toMatchObject({
			status: "skipped",
			reason: "robots-unreachable",
			error: "refused",
		});
	});
});

describe("isHtmlAnswer", () => {
	it("is true only for a page that works", () => {
		expect(isHtmlAnswer(makeAnswer())).toBe(true);
		expect(isHtmlAnswer(makeAnswer({ status: 404 }))).toBe(false);
		expect(isHtmlAnswer(makeAnswer({ contentType: "text/plain" }))).toBe(false);
		expect(isHtmlAnswer(makeAnswer({ headers: { "cf-mitigated": "challenge" } }))).toBe(false);
	});
});

import { describe, expect, it } from "vitest";

import { judgeAnswer } from "./answerStatus";

/** Judge an answer with a status and headers. */
function judge(status: number | null, headers: Record<string, string> = {}, error: string | null = null): unknown {
	return judgeAnswer({ status, headers, error });
}

describe("judgeAnswer", () => {
	it.each([200, 204, 206, 304])("takes %d for a page that works", (status) => {
		expect(judge(status)).toEqual({ status: "ok", error: null });
	});

	it.each([401, 403, 429, 451, 999])("takes %d for a site that turns the checker away", (status) => {
		expect(judge(status)).toEqual({ status: "blocked", error: `HTTP ${status}` });
	});

	it.each([400, 404, 410, 500, 503])("takes %d for broken", (status) => {
		expect(judge(status)).toEqual({ status: "broken", error: `HTTP ${status}` });
	});

	it.each([
		[403, "cf-mitigated", "challenge", "Cloudflare"],
		[503, "cf-mitigated", "Challenge", "Cloudflare"],
		[202, "x-amzn-waf-action", "challenge", "AWS WAF"],
		[405, "x-amzn-waf-action", "captcha", "AWS WAF"],
		[429, "x-vercel-mitigated", "deny", "Vercel"],
	])("knows a test for people by its header, whatever the status: %d %s", (status, name, value, service) => {
		const error = `HTTP ${status}, a test for people instead of the page (${service})`;

		expect(judge(status, { [name]: value })).toEqual({ status: "blocked", error });
	});

	it("doesn't take a service that only passes the page on for a test", () => {
		expect(judge(200, { server: "cloudflare", "cf-ray": "1" })).toEqual({ status: "ok", error: null });
		expect(judge(503, { server: "cloudflare", "cf-mitigated": "" })).toMatchObject({ status: "broken" });
	});

	it("gives the reason when there was no answer", () => {
		expect(judge(null, {}, "connect ECONNREFUSED")).toEqual({ status: "broken", error: "connect ECONNREFUSED" });
		expect(judge(null)).toEqual({ status: "broken", error: "No answer" });
	});
});

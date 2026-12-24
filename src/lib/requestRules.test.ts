import type { BrowserContext } from "playwright-core";

import { describe, expect, it, vi } from "vitest";

import { applyRequestRules, parseOwnHeaders } from "./requestRules";

type Rules = Parameters<typeof applyRequestRules>[1];

const OWN_RULES: Rules = {
	headers: { "x-key": "value" },
	isOwnUrl: (url) => url.hostname === "own.test",
	blockMedia: false,
};

/** Apply rules to a stand-in browser and send one request through them. */
async function sendRequest(
	rules: Rules,
	url: string,
	resourceType = "document",
	continueRequest = vi.fn().mockResolvedValue(undefined),
): Promise<{ abort: ReturnType<typeof vi.fn>; continueRequest: ReturnType<typeof vi.fn> }> {
	const abort = vi.fn().mockResolvedValue(undefined);
	const route = {
		request: () => ({ url: () => url, resourceType: () => resourceType, headers: () => ({ accept: "text/html" }) }),
		continue: continueRequest,
		abort,
	};
	const context = {
		route: async (_pattern: string, handler: (value: unknown) => Promise<void>): Promise<void> => handler(route),
	};
	await applyRequestRules(context as unknown as BrowserContext, rules);
	return { abort, continueRequest };
}

describe("applyRequestRules", () => {
	it("adds the headers to requests to the user's own site", async () => {
		const { continueRequest } = await sendRequest(OWN_RULES, "https://own.test/a");

		expect(continueRequest).toHaveBeenCalledWith({ headers: { accept: "text/html", "x-key": "value" } });
	});

	it("keeps the headers from other sites", async () => {
		const { continueRequest } = await sendRequest(OWN_RULES, "https://other.test/a");

		expect(continueRequest).toHaveBeenCalledWith({});
	});

	it("stops images, video, sound and fonts only when asked", async () => {
		const blocking = { ...OWN_RULES, headers: {}, blockMedia: true };

		expect((await sendRequest(blocking, "https://own.test/a.png", "image")).abort).toHaveBeenCalledOnce();
		expect((await sendRequest(blocking, "https://own.test/a.css", "stylesheet")).abort).not.toHaveBeenCalled();
		expect((await sendRequest(OWN_RULES, "https://own.test/a.png", "image")).abort).not.toHaveBeenCalled();
	});

	it("ends a request the browser wouldn't send on, so that the page doesn't wait for ever", async () => {
		const refuse = vi.fn().mockRejectedValue(new Error("Unsafe header: host"));

		expect((await sendRequest(OWN_RULES, "https://own.test/a", "document", refuse)).abort).toHaveBeenCalledOnce();
	});

	it("doesn't look at requests when there is nothing to do", async () => {
		const { continueRequest } = await sendRequest({ ...OWN_RULES, headers: {} }, "https://own.test/a");

		expect(continueRequest).not.toHaveBeenCalled();
	});
});

describe("parseOwnHeaders", () => {
	it("puts the names in lower case", () => {
		expect(parseOwnHeaders({ "X-Key": "Value" })).toEqual({ "x-key": "Value" });
	});

	it("refuses cookies, which would be left out without a word", () => {
		expect(() => parseOwnHeaders({ Cookie: "a=b" })).toThrow("Use --cookie instead");
	});
});

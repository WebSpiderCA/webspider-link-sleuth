import type { BrowserContext, Page } from "playwright-core";

import { describe, expect, it, vi } from "vitest";

import { EventEmitter } from "node:events";

import { addOwnHeaders, applyRequestRules, parseOwnHeaders, stopRequests } from "./requestRules";

type Rules = Parameters<typeof applyRequestRules>[1];

// The same with a real browser is tested in test/e2e/browserClient.test.ts.

/** Apply rules to a stand-in browser and send one request through them. */
async function sendRequest(
	rules: Rules,
	resourceType = "document",
	continueRequest = vi.fn().mockResolvedValue(undefined),
): Promise<{ abort: ReturnType<typeof vi.fn>; continueRequest: ReturnType<typeof vi.fn> }> {
	const abort = vi.fn().mockResolvedValue(undefined);
	const route = { request: () => ({ resourceType: () => resourceType }), continue: continueRequest, abort };
	const context = {
		route: async (_pattern: string, handler: (value: unknown) => Promise<void>): Promise<void> => handler(route),
	};
	await applyRequestRules(context as unknown as BrowserContext, rules);
	return { abort, continueRequest };
}

/** Make a stand-in page, and what its DevTools session is told. */
function makePage(send = vi.fn().mockResolvedValue({})): { page: Page; cdp: EventEmitter; send: typeof send } {
	const cdp = Object.assign(new EventEmitter(), { send });
	return { page: { context: () => ({ newCDPSession: async () => cdp }) } as unknown as Page, cdp, send };
}

describe("applyRequestRules", () => {
	it("stops images, video, sound and fonts only when asked", async () => {
		const blocking = { hasHeaders: false, blockMedia: true };

		expect((await sendRequest(blocking, "image")).abort).toHaveBeenCalledOnce();
		expect((await sendRequest(blocking, "stylesheet")).abort).not.toHaveBeenCalled();
		expect((await sendRequest({ hasHeaders: true, blockMedia: false }, "image")).abort).not.toHaveBeenCalled();
	});

	it("ends a request the browser wouldn't send on, so that the page doesn't wait for ever", async () => {
		const refuse = vi.fn().mockRejectedValue(new Error("Target closed"));

		expect(
			(await sendRequest({ hasHeaders: true, blockMedia: false }, "document", refuse)).abort,
		).toHaveBeenCalledOnce();
	});

	it("doesn't look at requests when there is nothing to do", async () => {
		const { continueRequest } = await sendRequest({ hasHeaders: false, blockMedia: false });

		expect(continueRequest).not.toHaveBeenCalled();
	});
});

describe("addOwnHeaders", () => {
	const HEADERS = { "x-key": "value", accept: "text/html" };
	const isOwnUrl = (url: URL): boolean => url.hostname === "own.test";
	const pause = (cdp: EventEmitter, url: string): boolean =>
		cdp.emit("Fetch.requestPaused", { requestId: "1", request: { url, headers: { Accept: "*/*", Referer: "r" } } });

	it("adds them to a request to the user's own site, in place of those with the same name", async () => {
		const { page, cdp, send } = makePage();
		await addOwnHeaders(page, HEADERS, isOwnUrl);
		pause(cdp, "https://own.test/a");

		expect(send).toHaveBeenLastCalledWith("Fetch.continueRequest", {
			requestId: "1",
			headers: [
				{ name: "Referer", value: "r" },
				{ name: "x-key", value: "value" },
				{ name: "accept", value: "text/html" },
			],
		});
	});

	it.each(["https://other.test/a", "blob:https://own.test/1"])("leaves a request to %s as it is", async (url) => {
		const { page, cdp, send } = makePage();
		await addOwnHeaders(page, HEADERS, isOwnUrl);
		pause(cdp, url);

		expect(send).toHaveBeenLastCalledWith("Fetch.continueRequest", { requestId: "1" });
	});

	it("ends a request the browser wouldn't send on, so that the page doesn't wait for ever", async () => {
		const { page, cdp, send } = makePage();
		await addOwnHeaders(page, HEADERS, isOwnUrl);
		send.mockRejectedValueOnce(new Error("Unsafe header: host"));
		pause(cdp, "https://own.test/a");
		await vi.waitFor(() => expect(send).toHaveBeenLastCalledWith("Fetch.failRequest", expect.anything()));
	});

	it("doesn't look at requests without headers to add", async () => {
		const { page, send } = makePage();
		await addOwnHeaders(page, {}, isOwnUrl);

		expect(send).not.toHaveBeenCalled();
	});
});

describe("stopRequests", () => {
	it("stops the scripts first: they could ask again", async () => {
		const { page, send } = makePage();
		await stopRequests(page);

		expect(send.mock.calls.map(([method]) => String(method))).toEqual([
			"Emulation.setScriptExecutionDisabled",
			"Page.stopLoading",
		]);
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

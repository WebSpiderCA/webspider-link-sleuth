import { describe, expect, it, vi } from "vitest";

import { getBrowserErrorText, isDroppedConnection, waitIfClosing } from "./browserErrors";

describe("getBrowserErrorText", () => {
	it("gives the browser's own words, without the address", () => {
		const err = new Error("page.goto: net::ERR_CERT_DATE_INVALID at https://site.test/a?ticket=77\nCall log:\n - x");

		expect(getBrowserErrorText(err)).toBe("net::ERR_CERT_DATE_INVALID");
	});
});

describe("isDroppedConnection", () => {
	it.each([
		["net::ERR_EMPTY_RESPONSE", true],
		["net::ERR_CONNECTION_RESET", true],
		["net::ERR_CONNECTION_REFUSED", false],
		["net::ERR_CERT_AUTHORITY_INVALID", false],
	])("%s: %s", (error, expected) => {
		expect(isDroppedConnection(error)).toBe(expected);
	});
});

describe("waitIfClosing", () => {
	it("waits until the browser is gone", async () => {
		let count = 0;
		const sleep = vi.fn(async () => {});
		await waitIfClosing(new Error("Target closed"), { isBrowserRunning: () => count++ < 2, sleep });

		expect(sleep).toHaveBeenCalledTimes(2);
	});

	it("gives up on a browser that doesn't go, and doesn't wait after any other failure", async () => {
		const sleep = vi.fn(async () => {});
		await waitIfClosing(new Error("net::ERR_ABORTED"), { isBrowserRunning: () => true, sleep });
		expect(sleep).toHaveBeenCalledTimes(30);

		sleep.mockClear();
		await waitIfClosing(new Error("net::ERR_FAILED"), { isBrowserRunning: () => true, sleep });
		expect(sleep).not.toHaveBeenCalled();
	});
});

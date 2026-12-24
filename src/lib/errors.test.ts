import { describe, expect, it } from "vitest";

import { getErrorMessage } from "./errors";

describe("getErrorMessage", () => {
	it("keeps what went wrong, without Playwright's method and call log", () => {
		const err = new Error(
			"page.goto: net::ERR_NAME_NOT_RESOLVED at https://user:pass@example.com/\n" +
				"\x1b[2mCall log:\x1b[22m\n\x1b[2m  - navigating, x-site: door\x1b[22m\n",
		);
		expect(getErrorMessage(err)).toBe("net::ERR_NAME_NOT_RESOLVED at https://<SECRET>@example.com/");
	});

	it("finds the call log whatever its colours, and only at the start of a line", () => {
		for (const colours of ["", "\x1b[38;5;242m", "\x1b[1m\x1b[38;2;100;100;100m  "]) {
			expect(getErrorMessage(new Error(`page.goto: boom\n${colours}Call log:\n  - x-site: door`))).toBe("boom");
		}
		expect(getErrorMessage(new Error("no Call log: found"))).toBe("no Call log: found");
	});

	it("doesn't take a Playwright method for the label of a secret", () => {
		const err = new Error("browserContext.addCookies: Cookie should have a url or a domain");
		expect(getErrorMessage(err)).toBe("Cookie should have a url or a domain");
	});

	it("leaves out Node's hint about its own switches", () => {
		const reason = "self-signed certificate";
		const hint = "; if the root CA is installed locally, try running Node.js with --use-system-ca";
		expect(getErrorMessage(new Error(reason + hint))).toBe(reason);
	});

	it("puts the message on one line, hides secrets and cuts it at 300 characters", () => {
		expect(getErrorMessage(new Error("first\n  second"))).toBe("first second");
		expect(getErrorMessage(new Error("sent\nauthorization: Basic dTpw"))).toBe("sent authorization: <SECRET>");
		expect(getErrorMessage("x".repeat(1000))).toHaveLength(300);
	});

	it("is never empty", () => {
		expect(getErrorMessage(Object.assign(new AggregateError([]), { code: "ECONNREFUSED" }))).toBe("ECONNREFUSED");
		expect(getErrorMessage(new TypeError(" "))).toBe("TypeError");
		expect(getErrorMessage({ message: "from another realm" })).toBe("from another realm");
		for (const err of [undefined, null, "", {}, "Call log:\n - x"]) expect(getErrorMessage(err)).toBe("Unknown error");
	});
});

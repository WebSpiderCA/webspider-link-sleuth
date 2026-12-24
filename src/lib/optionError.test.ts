import { describe, expect, it } from "vitest";

import { OptionError, quoteValue } from "./optionError";

describe("OptionError", () => {
	it("keeps the setting and the problem apart", () => {
		const error = new OptionError("depth", "must be a number.");

		expect(error.message).toBe("depth must be a number.");
		expect(error.getOption()).toBe("depth");
		expect(error.getProblem()).toBe("must be a number.");
	});
});

describe("quoteValue", () => {
	it("hides a login, also in an address without its scheme", () => {
		expect(quoteValue("ann:s3cret@example.com/a")).toBe('"<SECRET>@example.com/a"');
		expect(quoteValue("htp://ann:s3@cret@example.com")).toBe('"<SECRET>@example.com"');
		expect(quoteValue("example.com/?token=s3cret")).toBe('"example.com/?token=<SECRET>"');
	});

	it("gives one short line", () => {
		expect(quoteValue("a\n\x1b[31mb\u0007")).toBe('"a b"');
		expect(quoteValue("x".repeat(500))).toHaveLength(82);
	});
});

import { describe, expect, it } from "vitest";

import { getErrorDetails } from "./errorDetails";

describe("getErrorDetails", () => {
	it("gives the message and stack of an error and its causes, without secrets", () => {
		const cause = new TypeError("Refused\nCall log:\n  - x-key: s3cret");
		const lines = getErrorDetails(new Error("It broke", { cause }));

		expect(lines[0]).toBe("Error: It broke");
		expect(lines).toContain("Cause: TypeError: Refused");
		expect(lines.filter((line) => line.startsWith("    at ")).length).toBeGreaterThan(1);
		expect(lines.join("\n")).not.toContain("s3cret");
	});

	it("handles what isn't an error, and an error that causes itself", () => {
		const loop = new Error("Loop");
		loop.cause = loop;

		expect(getErrorDetails("text")).toEqual(["text"]);
		expect(getErrorDetails(null)).toEqual(["Unknown error"]);
		expect(getErrorDetails(loop).filter((line) => line.includes("Error: Loop"))).toHaveLength(20);
	});
});

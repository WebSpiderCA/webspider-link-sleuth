import { describe, expect, it } from "vitest";

import { isRecord } from "./typeGuards";

describe("isRecord", () => {
	it("is true only for an object with named fields", () => {
		expect(isRecord({})).toBe(true);
		expect(isRecord({ a: 1 })).toBe(true);
		for (const value of [null, undefined, [], "text", 1, true]) expect(isRecord(value)).toBe(false);
	});
});

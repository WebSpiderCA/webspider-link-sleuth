import { describe, expect, it } from "vitest";

import { applyEdits } from "./textEdits";

describe("applyEdits", () => {
	it("replaces, adds and removes, in whatever order the changes are", () => {
		const edits = [
			{ start: 6, end: 7, text: "" },
			{ start: 0, end: 1, text: "xyz" },
			{ start: 3, end: 3, text: "+" },
			{ start: 1, end: 2, text: "B" },
		];

		expect(applyEdits("abcdefg", edits)).toBe("xyzBc+def");
	});

	it("gives the text back when nothing changes", () => {
		expect(applyEdits("abc", [])).toBe("abc");
	});
});

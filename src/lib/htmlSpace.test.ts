import { describe, expect, it } from "vitest";

import { trimHtmlSpace } from "./htmlSpace";

describe("trimHtmlSpace", () => {
	it("removes the white space around a text", () => {
		expect(trimHtmlSpace("\t\n\f\r /a b.html \r\n")).toBe("/a b.html");
		expect(trimHtmlSpace(" \n ")).toBe("");
		expect(trimHtmlSpace("")).toBe("");
	});

	it("keeps a no-break space, which is part of the address", () => {
		expect(trimHtmlSpace("\u00a0/a.html ")).toBe("\u00a0/a.html");
	});
});

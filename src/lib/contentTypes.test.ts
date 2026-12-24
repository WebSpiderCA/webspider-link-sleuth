import { describe, expect, it } from "vitest";

import { getMediaType, isCssType, isGzipType, isHtmlType, isScriptType } from "./contentTypes";

describe("content types", () => {
	it("are read without parameters and letter case", () => {
		expect(getMediaType(" Text/HTML ; charset=utf-8")).toBe("text/html");
		expect(getMediaType("")).toBe("");
	});

	it("are told apart", () => {
		expect(["text/html; charset=x", "application/xhtml+xml", "text/plain", ""].map(isHtmlType)).toEqual([
			true,
			true,
			false,
			false,
		]);
		expect(["TEXT/CSS", "text/html"].map(isCssType)).toEqual([true, false]);
		expect(["application/x-javascript", "text/javascript;charset=utf-8", "application/json"].map(isScriptType)).toEqual(
			[true, true, false],
		);
		expect(["application/x-gzip", "application/zip"].map(isGzipType)).toEqual([true, false]);
	});
});

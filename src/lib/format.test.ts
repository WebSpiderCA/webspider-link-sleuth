import { describe, expect, it } from "vitest";

import { formatBytes, formatDuration, formatQuantity, parseSize, shortenText, toSingleLine } from "./format";

/** One second, minute and hour in milliseconds. */
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

describe("formatBytes", () => {
	it("uses the largest unit that fits, with three digits", () => {
		const sizes: [number, string][] = [
			[0, "0 B"],
			[1023, "1023 B"],
			[1024, "1.00 KB"],
			[1536, "1.50 KB"],
			[12.34 * 1024, "12.3 KB"],
			[120 * 1024 ** 2, "120 MB"],
			[1.5 * 1024 ** 3, "1.50 GB"],
			[5000 * 1024 ** 4, "5000 TB"],
		];
		for (const [bytes, text] of sizes) expect(formatBytes(bytes)).toBe(text);
	});

	it("moves to the next unit instead of showing 1024", () => {
		expect(formatBytes(1024 ** 2 - 1)).toBe("1.00 MB");
		expect(formatBytes(1024 ** 3 - 1)).toBe("1.00 GB");
	});

	it("doesn't gain a digit by rounding", () => {
		expect(formatBytes(9.999 * 1024)).toBe("10.0 KB");
		expect(formatBytes(99.99 * 1024)).toBe("100 KB");
	});

	it("says when the size isn't known", () => {
		for (const bytes of [NaN, Infinity, -1]) expect(formatBytes(bytes)).toBe("unknown");
	});
});

describe("formatDuration", () => {
	it("shows the parts that matter", () => {
		const durations: [number, string][] = [
			[0, "0ms"],
			[250.4, "250ms"],
			[4.2 * SECOND, "4.20s"],
			[42.31 * SECOND, "42.3s"],
			[MINUTE, "1m 0s"],
			[2 * MINUTE + 5 * SECOND, "2m 5s"],
			[HOUR + 5 * SECOND, "1h 0m 5s"],
			[30 * HOUR, "30h 0m 0s"],
		];
		for (const [ms, text] of durations) expect(formatDuration(ms)).toBe(text);
	});

	it("never shows 60 seconds, 60 minutes or 1000 milliseconds", () => {
		expect(formatDuration(119.6 * SECOND)).toBe("2m 0s");
		expect(formatDuration(59.96 * SECOND)).toBe("1m 0s");
		expect(formatDuration(HOUR - 400)).toBe("1h 0m 0s");
		expect(formatDuration(999.6)).toBe("1.00s");
	});

	it("shows a time that ran backwards as none, and says when it isn't known", () => {
		expect(formatDuration(-5)).toBe("0ms");
		expect(formatDuration(NaN)).toBe("unknown");
	});
});

describe("formatQuantity", () => {
	it("says one and several properly", () => {
		expect([0, 1, 2, 1.5].map((count) => formatQuantity(count, "page"))).toEqual([
			"0 pages",
			"1 page",
			"2 pages",
			"1.5 pages",
		]);
		expect(formatQuantity(1, "address", "addresses")).toBe("1 address");
		expect(formatQuantity(3, "address", "addresses")).toBe("3 addresses");
	});
});

describe("parseSize", () => {
	it("reads a number with or without a unit", () => {
		const sizes: [string, number][] = [
			["1024", 1024],
			["0", 0],
			["10b", 10],
			["500k", 500 * 1024],
			["100MB", 100 * 1024 ** 2],
			[" 1.5 GB ", 1.5 * 1024 ** 3],
			["1t", 1024 ** 4],
		];
		for (const [text, bytes] of sizes) expect(parseSize(text), text).toBe(bytes);
	});

	it("throws with the text for anything else", () => {
		for (const text of ["", "m", "-1", "1e3", "10 mbit", "1,5g", ".5m", "100 000", "9999999999t"]) {
			expect(() => parseSize(text), text).toThrow(`Invalid size '${text}'`);
		}
	});
});

describe("toSingleLine", () => {
	it("makes each run of white space and control characters one space", () => {
		expect(toSingleLine("  a\r\n\tb\u0000\u0007 c\u2028d \u0085 e ")).toBe("a b c d e");
	});

	it("removes terminal colours and text direction characters", () => {
		expect(toSingleLine("\x1b[31mred\x1b[0m \x1b[2Jcleared")).toBe("red cleared");
		expect(toSingleLine("a\u202egnp.exe")).toBe("a gnp.exe");
		expect(toSingleLine("\x1b]0;title\x07")).toBe("]0;title");
	});
});

describe("shortenText", () => {
	it("keeps a text that fits and cuts one that doesn't", () => {
		expect(shortenText("12345", 5)).toBe("12345");
		expect(shortenText("123456", 5)).toBe("1234…");
	});

	it("doesn't cut a character in two", () => {
		expect(shortenText("abc😀def", 5)).toBe("abc…");
	});
});

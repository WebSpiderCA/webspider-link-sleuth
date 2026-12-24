import { describe, expect, it } from "vitest";

import { cleanName, getCode, getNameKey, shortenName } from "./fileNames";

describe("cleanName", () => {
	it.each([
		["about", "about"],
		["caf%C3%A9 1", "café 1"],
		["%E4%BD%A0%E5%A5%BD", "你好"],
		["100%", "100%"],
		["a%26b%23c", "a&b#c"],
		[".htaccess", ".htaccess"],
	])("keeps what every system allows: %s", (part, name) => {
		expect(cleanName(part)).toBe(name);
	});

	it.each([
		["..", "_"],
		[".", "_"],
		["%2e%2e", "_"],
		["", "_"],
		["%20", "_"],
		["..%2f..%2fetc", ".._.._etc"],
		["..%5c..%5cwindows", ".._.._windows"],
		["C:", "C_"],
		["C%3A%5Cx", "C__x"],
		["%5C%5Cserver", "__server"],
		["a%00b%0Ac%7F", "a_b_c_"],
		['a<b>c"d|e?f*g', "a_b_c_d_e_f_g"],
		["a%3Ab", "a_b"],
	])("can't lead out of its folder or break a rule of Windows: %s", (part, name) => {
		expect(cleanName(part)).toBe(name);
	});

	it.each([
		["a.", "a"],
		["a..%20.", "a"],
		["a%20", "a"],
		["%20a", " a"],
	])("leaves off dots and spaces at the end: %s", (part, name) => {
		expect(cleanName(part)).toBe(name);
	});

	it.each([
		["CON", "_CON"],
		["nul.txt", "_nul.txt"],
		["Aux.tar.gz", "_Aux.tar.gz"],
		["com1", "_com1"],
		["LPT9.html", "_LPT9.html"],
		["COM%C2%B9.txt", "_COM¹.txt"],
		["conin$", "_conin$"],
		["nul%20.txt", "_nul .txt"],
		["con.", "_con"],
	])("changes the name of a Windows device: %s", (part, name) => {
		expect(cleanName(part)).toBe(name);
	});

	it.each(["console", "com", "com10", "null.txt", "my.con"])(
		"keeps a name that only looks like a device: %s",
		(name) => {
			expect(cleanName(name)).toBe(name);
		},
	);

	it("changes a name that can be Windows' short name of another file", () => {
		expect(cleanName("LONGNA~1.HTM")).toBe("LONGNA_1.HTM");
		expect(cleanName("~john")).toBe("~john");
	});

	it("replaces characters that can't be seen or that turn the text around", () => {
		expect(cleanName("exe%E2%80%AEgpj.exe")).toBe("exe_gpj.exe");
		expect(cleanName("a%E2%80%8Bb%EF%BB%BFc%C2%ADd%E2%80%A8e")).toBe("a_b_c_d_e");
	});

	it("writes a letter with an accent one way", () => {
		expect(cleanName("cafe%CC%81")).toBe("caf\u00e9");
	});

	it("replaces bytes that aren't UTF-8", () => {
		expect(cleanName("caf%E9")).toBe("caf_");
	});

	it("takes no longer than a moment for a long run of dots", () => {
		const startedAt = performance.now();
		cleanName(`${"%2e".repeat(200_000)}x`);
		expect(performance.now() - startedAt).toBeLessThan(2_000);
	});
});

describe("shortenName", () => {
	it("keeps a name that fits", () => {
		expect(shortenName("éé", 4)).toBe("éé");
	});

	it("cuts a long name and adds a code of all of it", () => {
		const first = shortenName(`${"a".repeat(200)}1`, 50);
		const second = shortenName(`${"a".repeat(200)}2`, 50);

		expect(first).toBe(`${"a".repeat(41)}-${getCode(`${"a".repeat(200)}1`)}`);
		expect(second).not.toBe(first);
	});

	it("counts bytes, and cuts no character in half", () => {
		const name = shortenName("😀".repeat(50), 50);

		expect(Buffer.byteLength(name)).toBeLessThanOrEqual(50);
		expect(name).toMatch(/^(?:😀){10}-[\da-f]{8}$/u);
	});
});

describe("getNameKey", () => {
	it.each([
		["About/Us.html", "about/us.HTML"],
		["caf\u00e9", "cafe\u0301"],
		["\u00c9", "e\u0301"],
		["\u03c3", "\u03c2"],
	])("is the same for names some system takes for one: %s and %s", (first, second) => {
		expect(getNameKey(first)).toBe(getNameKey(second));
	});

	it("differs for other names", () => {
		expect(getNameKey("a")).not.toBe(getNameKey("á"));
	});
});

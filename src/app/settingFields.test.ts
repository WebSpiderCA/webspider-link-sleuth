import { describe, expect, it } from "vitest";

import { makeJobView, SAMPLE_INFO } from "../../test/fixtures/appResults";
import { getFields } from "./settingFields";
import { getChangedSettings, nameSettings } from "./settingTexts";

const SECRET_NAMES = ["headers", "cookies", "userAgent"];

describe("getFields", () => {
	it.each(["check", "mirror"] as const)("has every setting of a %s that the server knows, once", (mode) => {
		const names = getFields(mode).map(({ name }) => name);
		expect([...names].sort()).toEqual([...Object.keys(SAMPLE_INFO.defaults[mode]), ...SECRET_NAMES].sort());
	});

	it("marks what can be a secret", () => {
		const secret = getFields("check").filter(({ isSecret }) => isSecret);
		expect(secret.map(({ name }) => name)).toEqual(SECRET_NAMES);
	});
});

describe("getChangedSettings", () => {
	it("names only what is different, and never a secret's value", () => {
		expect(getChangedSettings(makeJobView(), SAMPLE_INFO)).toEqual([]);
		const settings = {
			...SAMPLE_INFO.defaults.check,
			depth: 2,
			noExternal: true,
			exclude: ["/a", "/b"],
			browser: "chrome",
		};
		const secretSettings = { hasUserAgent: true, headerNames: ["x-a"], cookieNames: ["c"], hasLogin: true };
		expect(getChangedSettings(makeJobView({ settings, secretSettings }), SAMPLE_INFO)).toEqual([
			["Clicks from the start page", "2"],
			["Check links to other websites too", "No"],
			["Leave out these addresses", "/a, /b"],
			["Browser", "Google Chrome"],
			["Headers sent", "x-a"],
			["Cookies sent", "c"],
			["Browser name to send", "Yes"],
			["User name and password", "Yes"],
		]);
	});
});

describe("nameSettings", () => {
	it("puts the form's words for options, and leaves addresses alone", () => {
		expect(nameSettings("It reached its limit of 5 addresses (--max-urls), so")).toContain('("Address limit"),');
		expect(nameSettings("Or use --skip-existing to keep them.")).toBe(
			'Or use "Keep files that are there already" to keep them.',
		);
		const other = "Reading https://site.test/?--max-urls (--other)";
		expect(nameSettings(other)).toBe(other);
	});
});

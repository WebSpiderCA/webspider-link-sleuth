import type { RawOptions, RunPlaces } from "../types/options";

import { describe, expect, it } from "vitest";

import { CHECK_DEFAULTS, MIRROR_DEFAULTS } from "./optionLimits";
import { OptionError } from "./optionError";
import { redactText } from "./redact";
import { parseCheckOptions, parseMirrorOptions } from "./runOptions";

const PLACES: RunPlaces = { outputDir: "out", browser: { name: "Chrome", path: "chrome.exe" } };
const START = { startUrls: ["https://example.com/"] };
const SECRET = "s3cret";

/** Get what is wrong with a mirror's settings, which are all of a check's and more, or null when nothing is. */
function getProblem(raw: RawOptions): string | null {
	try {
		parseMirrorOptions({ ...START, ...raw }, PLACES);
		return null;
	} catch (err) {
		if (!(err instanceof OptionError)) throw err;
		return err.message;
	}
}

describe("parseCheckOptions", () => {
	it("fills in every default", () => {
		expect(parseCheckOptions(START, PLACES)).toEqual({ ...CHECK_DEFAULTS, ...PLACES, ...START });
	});

	it("turns the anchors off", () => {
		expect(parseCheckOptions({ ...START, checkAnchors: false }, PLACES).checkAnchors).toBe(false);
	});

	it("reads the same from texts as from JSON values", () => {
		const numbers = { depth: 3, concurrency: 8, delayMs: 0, timeoutMs: 5000, waitMs: 20, maxUrls: 10 };
		const texts = Object.fromEntries(Object.entries(numbers).map(([name, value]) => [name, String(value)]));

		expect(parseCheckOptions({ ...START, ...numbers }, PLACES)).toMatchObject(numbers);
		expect(parseCheckOptions({ ...START, ...texts }, PLACES)).toMatchObject(numbers);
	});

	it("takes null as no limit on the depth", () => {
		expect(parseCheckOptions({ ...START, depth: null }, PLACES).depth).toBeNull();
		expect(parseMirrorOptions({ ...START, depth: null }, PLACES).depth).toBeNull();
	});

	it("refuses the settings of a mirror, and those that name a place on the computer", () => {
		for (const name of ["noParent", "outputDir", "browser", "profileDir", "__proto__", "Depth"]) {
			const raw = JSON.parse(`{"startUrls":["https://example.com/"],"${name}":"x"}`) as RawOptions;
			expect(() => parseCheckOptions(raw, PLACES), name).toThrow(`"${name}" isn't a setting here.`);
		}
	});
});

describe("parseMirrorOptions", () => {
	it("fills in every default", () => {
		expect(parseMirrorOptions(START, PLACES)).toEqual({ ...MIRROR_DEFAULTS, ...PLACES, ...START });
	});

	it("splits extensions at commas", () => {
		const options = parseMirrorOptions({ ...START, accept: "png, .jpg,", reject: ["zip,exe", "iso"] }, PLACES);

		expect(options.accept).toEqual(["png", ".jpg"]);
		expect(options.reject).toEqual(["zip", "exe", "iso"]);
	});

	it("refuses null, but as the depth", () => {
		for (const name of ["startUrls", "userAgent", ...Object.keys(MIRROR_DEFAULTS)]) {
			const problem = getProblem({ [name]: null });
			if (name === "depth") expect(problem).toBeNull();
			else expect(problem, name).toMatch(new RegExp(`^${name} must be `));
		}
	});

	it("refuses extensions that would never match a file, or none at all", () => {
		for (const accept of ["*.png", "image/png", "tar.gz", ".", ","]) {
			expect(getProblem({ accept }), accept).toMatch(/^accept must (be file extensions|have at least one)/);
		}
	});

	it("reads sizes", () => {
		const options = parseMirrorOptions({ ...START, maxFileBytes: "1.5k", maxTotalBytes: 2048 }, PLACES);

		expect(options).toMatchObject({ maxFileBytes: 1536, maxTotalBytes: 2048 });
		for (const size of ["0", 0, -1, "big", "1 parsec", true]) {
			expect(getProblem({ maxFileBytes: size }), String(size)).toMatch(/^maxFileBytes must be a size such as 500k/);
		}
	});
});

describe("the settings of both", () => {
	it("takes an empty text as not given", () => {
		const names = ["depth", "concurrency", "maxFileBytes", "accept", "include", "headers", "lang", "userAgent"];
		const raw = Object.fromEntries(names.map((name) => [name, ""]));

		expect(parseMirrorOptions({ ...START, ...raw }, PLACES)).toEqual({ ...MIRROR_DEFAULTS, ...PLACES, ...START });
	});

	it("refuses a number that is out of range, or isn't a whole one", () => {
		expect(getProblem({ concurrency: "0" })).toBe('concurrency must be a whole number from 1 to 32, not "0".');
		for (const depth of ["-1", "1.5", "1e3", "0x10", "ten", 1.5, NaN, Infinity]) {
			expect(getProblem({ depth }), String(depth)).toMatch(/^depth must be a whole number from 0 to 1000000, not "/);
		}
		expect(getProblem({ depth: {} })).toBe("depth must be a whole number from 0 to 1000000.");
	});

	it("refuses a time limit in seconds, with which every link would look broken", () => {
		expect(getProblem({ timeoutMs: "30" })).toBe(
			'timeoutMs must be a whole number of milliseconds from 1000 to 3600000, not "30".',
		);
	});

	it("refuses a value of the wrong type", () => {
		expect(getProblem({ sameDomain: "yes" })).toBe("sameDomain must be on or off (true or false).");
		expect(getProblem({ lang: 5 })).toBe("lang must be a text.");
		expect(getProblem({ include: ["a", 5] })).toBe("include must be a list of texts.");
	});

	it("refuses an address that isn't a whole web address, without its login", () => {
		expect(getProblem({ startUrls: [] })).toMatch("must have at least one address");
		for (const address of ["example.com", "ftp://example.com/", "/about", "", "file:///c:/a.html"]) {
			expect(getProblem({ startUrls: ["https://example.com/", address] }), address).toBe(
				`startUrls must be whole web addresses, such as https://example.com/, not "${address}".`,
			);
		}
		expect(getProblem({ startUrls: [`ann:${SECRET}@example.com`] })).not.toContain(SECRET);
	});

	it("refuses two logins", () => {
		const startUrls = [`https://ann:${SECRET}@example.com/`, `https://bob:${SECRET}@example.com/`];

		expect(getProblem({ startUrls })).toBe(
			"startUrls can't be used. The start addresses have more than one login. Check the sites one at a time.",
		);
	});

	it("refuses a pattern that can't be used, and names the setting", () => {
		expect(getProblem({ exclude: ["re:("] })).toMatch(/^exclude can't be used\. The filter pattern "re:\("/);
		for (const option of ["include", "exclude"]) {
			for (const login of [`ann:${SECRET}@`, `https://ann:${SECRET}@`]) {
				expect(getProblem({ [option]: [`re:${login}example.com/(`] }), login).not.toContain(SECRET);
			}
		}
		expect(getProblem({ include: [" "] })).toMatch(/^include can't be used\. A filter pattern is empty/);
	});

	it("refuses a language Chrome doesn't know the form of", () => {
		expect(parseCheckOptions({ ...START, lang: "FR-ca" }, PLACES).lang).toBe("fr-CA");
		expect(getProblem({ lang: "en_US" })).toBe('lang must be a language code, such as en-US or fr, not "en_US".');
	});

	it("refuses a user agent that can't be sent", () => {
		expect(getProblem({ userAgent: "a\nb" })).toBe("userAgent has a character that can't be sent.");
	});
});

describe("headers and cookies", () => {
	it("splits a header at its first colon and a cookie at its first equals sign", () => {
		const raw = { ...START, headers: ["X-Test:  a:b ", "x-other:"], cookies: ["sid=a=b==", "list[0] = x y", "e="] };
		const options = parseCheckOptions(raw, PLACES);

		expect(options.headers).toEqual({ "x-test": "a:b", "x-other": "" });
		expect(options.cookies).toEqual([
			{ name: "sid", value: "a=b==" },
			{ name: "list[0]", value: "x y" },
			{ name: "e", value: "" },
		]);
	});

	it("lets a later header replace an earlier one", () => {
		expect(parseCheckOptions({ ...START, headers: ["X-A: 1", "x-a: 2"] }, PLACES).headers).toEqual({ "x-a": "2" });
	});

	it("never repeats what is wrong, because it may be a secret", () => {
		const wrongHeaders = [SECRET, `Bearer ${SECRET}: x`, `: ${SECRET}`, `X-Key: ${SECRET}\n`.replace("\n", "\nX: 1")];
		for (const header of [...wrongHeaders, `Cookie: a=${SECRET}`, `Host: ${SECRET}`]) {
			const problem = getProblem({ headers: [header] });
			expect(problem, header).toMatch(/^headers /);
			expect(problem, header).not.toContain(SECRET);
		}
		for (const cookie of [SECRET, `=${SECRET}`, `a=1; b=${SECRET}`, `a=${SECRET}\nb=1`]) {
			expect(getProblem({ cookies: [cookie] }), cookie).toBe(
				'cookies must look like "name=value", with each cookie on its own.',
			);
		}
	});

	it("refuses headers that Chrome leaves out without a word", () => {
		for (const name of ["Host", "Referer", "DNT", "Sec-Fetch-Mode", "Proxy-Authorization"]) {
			expect(getProblem({ headers: [`${name}: x`] }), name).toBe(
				`headers can't set "${name}", because the browser does that itself.`,
			);
		}
		expect(getProblem({ headers: ["Authorization: Basic YTpi"] })).toBeNull();
	});

	it("gives messages that the log doesn't take for secrets", () => {
		for (const header of ["Authorization", "Authorization: \u0007", "Proxy-Authorization: x", "Cookie: a=b"]) {
			const problem = getProblem({ headers: [header] }) ?? "";
			expect(redactText(problem)).toBe(problem);
		}
	});
});

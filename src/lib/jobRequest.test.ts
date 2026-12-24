import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppError } from "./httpReplies";
import { parseJobRequest } from "./jobRequest";

const PROFILE_DIR = "/app/browser-profile";
const CHECK = { mode: "check", startUrls: ["https://site.test/"] };

beforeEach(() => {
	// So that the tests need no browser.
	vi.stubEnv("CHROME_PATH", process.execPath);
});

afterEach(() => {
	vi.unstubAllEnvs();
});

/** Read a request. */
function parse(changes: Record<string, unknown> = {}): ReturnType<typeof parseJobRequest> {
	return parseJobRequest({ ...CHECK, ...changes }, PROFILE_DIR);
}

/** Get the code, the field and the message of the error that a request gives. */
function getError(changes: Record<string, unknown>): { code: string; field?: string; message: string } {
	try {
		parse(changes);
	} catch (err) {
		if (err instanceof AppError) return err.getReply().error;
		throw err;
	}
	throw new Error("The request was taken.");
}

describe("parseJobRequest", () => {
	it("fills in the defaults", () => {
		const plan = parse();
		expect(plan).toMatchObject({
			mode: "check",
			startUrls: ["https://site.test/"],
			settings: { depth: null, concurrency: 4, checkAnchors: true, browser: "auto", keepLogins: false },
			secretSettings: { hasUserAgent: false, headerNames: [], cookieNames: [], hasLogin: false },
			output: undefined,
		});
		expect(plan.options).toMatchObject({ outputDir: "", browser: { path: process.execPath }, profileDir: undefined });
		expect(parse({ mode: "mirror" }).settings).toMatchObject({ depth: 5, convertLinks: true });
	});

	it("uses the settings, and keeps what is secret out of what it shows", () => {
		const plan = parse({
			startUrls: ["https://name:hidden-1@site.test/a#b", "https://site.test/a"],
			settings: {
				depth: 2,
				include: ["/docs/"],
				userAgent: "hidden-2",
				headers: [{ name: "X-Check", value: "hidden-3: x" }],
				cookies: [{ name: "visit", value: "hidden-4=y" }],
				keepLogins: true,
			},
		});
		expect(plan.options).toMatchObject({
			depth: 2,
			userAgent: "hidden-2",
			headers: { "x-check": "hidden-3: x" },
			cookies: [{ name: "visit", value: "hidden-4=y" }],
			profileDir: PROFILE_DIR,
		});
		const shown = { ...plan, options: null };
		expect(JSON.stringify(shown)).not.toMatch(/hidden|name:/);
		expect(shown).toMatchObject({
			startUrls: ["https://site.test/a"],
			settings: { depth: 2, include: ["/docs/"], keepLogins: true },
			secretSettings: { hasUserAgent: true, headerNames: ["x-check"], cookieNames: ["visit"], hasLogin: true },
		});
	});

	it.each([
		[{ mode: "gui" }, "bad-request", "mode"],
		[{ mode: undefined }, "bad-request", "mode"],
		[{ extra: 1 }, "bad-request", undefined],
		[{ startUrls: "https://site.test/" }, "bad-request", "startUrls"],
		[{ startUrls: [] }, "bad-setting", "startUrls"],
		[{ startUrls: ["file:///etc/passwd"] }, "bad-setting", "startUrls"],
		[{ startUrls: [["https://site.test/"]] }, "bad-setting", "startUrls"],
		[{ startUrls: Array(21).fill("https://site.test/") }, "bad-setting", "startUrls"],
		[{ settings: [] }, "bad-request", "settings"],
		[{ settings: null }, "bad-request", "settings"],
		[{ output: null }, "bad-request", "output"],
		[{ settings: { depht: 3 } }, "bad-request", "settings"],
		[{ settings: { depth: 1.5 } }, "bad-setting", "settings.depth"],
		[{ settings: { concurrency: 1000 } }, "bad-setting", "settings.concurrency"],
		[{ settings: { checkAnchors: "no" } }, "bad-setting", "settings.checkAnchors"],
		[{ settings: { noParent: true } }, "bad-request", "settings"],
		[{ settings: { headers: "X: y" } }, "bad-setting", "settings.headers"],
		[{ settings: { headers: [{ name: "X" }] } }, "bad-setting", "settings.headers"],
		[{ settings: { headers: [{ name: "X: y", value: "z" }] } }, "bad-setting", "settings.headers"],
		[{ settings: { headers: [{ name: "X", value: "y", extra: 1 }] } }, "bad-request", "settings.headers"],
		[{ settings: { cookies: [{ name: "a", value: "b", domain: "c" }] } }, "bad-request", "settings.cookies"],
		[{ settings: { headers: [{ name: "Host", value: "z" }] } }, "bad-setting", "settings.headers"],
		[{ settings: { cookies: [{ name: "a=b", value: "c" }] } }, "bad-setting", "settings.cookies"],
		[{ settings: { keepLogins: "/home" } }, "bad-setting", "settings.keepLogins"],
		[{ output: "C:\\Windows" }, "bad-request", "output"],
		[{ output: {} }, "bad-request", "output"],
		[{ output: { place: "base", name: 1 } }, "bad-request", "output.name"],
		[{ output: { place: "base", path: "/etc" } }, "bad-request", "output"],
		[{ output: { job: "1", place: "base" } }, "bad-request", "output"],
	])("refuses %j", (changes, code, field) => {
		expect(getError(changes)).toMatchObject({ code });
		expect(getError(changes).field).toBe(field);
	});

	it("can't be told to use a program, a flag, a folder or a profile", () => {
		for (const browser of [process.execPath, "../chrome", { path: process.execPath }, "--gpu-launcher=calc"]) {
			expect(getError({ settings: { browser } }).field).toBe("settings.browser");
		}
		for (const name of ["browserPath", "outputDir", "profileDir", "args", "startUrls"]) {
			expect(getError({ settings: { [name]: "/tmp/x" } })).toMatchObject({ code: "bad-request", field: "settings" });
		}
	});

	it("names the setting for people, and doesn't repeat a secret", () => {
		expect(getError({ settings: { timeoutMs: 30 } }).message).toMatch(/^Time limit must be a whole number/);
		const secrets = {
			headers: [{ name: "X-Check", value: "hidden\n" + "x" }],
			cookies: [{ name: "a", value: "hidden;" }],
		};
		for (const [name, value] of Object.entries(secrets)) {
			expect(getError({ settings: { [name]: value } }).message).not.toContain("hidden");
		}
		expect(getError({ startUrls: ["ftp://name:hidden@site.test/"] }).message).not.toContain("hidden");
	});
});

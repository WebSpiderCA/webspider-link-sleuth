import type { JobMode } from "../types/app";
import type { FormValues } from "./formValues";

import { describe, expect, it } from "vitest";

import { makeJobView, SAMPLE_INFO } from "../../test/fixtures/appResults";
import { parseMirrorOptions } from "../lib/runOptions";
import { getFormValues, makeRepeatRequest, needsSecrets, parseAddresses, parseForm } from "./formValues";

const { defaults } = SAMPLE_INFO;

/** Read a form that is as it is at first, but for some fields. */
function parse(
	changes: FormValues = {},
	mode: JobMode = "check",
	addresses = "site.test",
): ReturnType<typeof parseForm> {
	return parseForm(mode, addresses, { ...getFormValues(mode, defaults[mode]), ...changes }, SAMPLE_INFO);
}

/** Get what is wrong with one field. */
function getProblem(field: string, value: string, mode: JobMode = "check"): string | undefined {
	const result = parse({ [field]: value }, mode);
	return result.valid ? undefined : result.problems.find((problem) => problem.field === field)?.message;
}

describe("parseForm", () => {
	it.each(["check", "mirror"] as const)("gives the first settings back as they were, for a %s", (mode) => {
		const result = parse({}, mode);
		if (!result.valid) throw new Error(JSON.stringify(result.problems));
		// Empty lists are left out: that is their default.
		const settings = Object.entries(defaults[mode]).filter(([, value]) => !Array.isArray(value));
		expect(result.request).toEqual({ mode, startUrls: ["https://site.test"], settings: Object.fromEntries(settings) });
	});

	it("makes a request that the server takes", () => {
		const result = parse(
			{
				accept: ".html, png",
				maxFileBytes: "1.5 MB",
				delayMs: "0,25",
				depth: "",
				headers: "X-Check: a:b",
				exclude: "/a/\n\n*.zip",
			},
			"mirror",
		);
		if (!result.valid) throw new Error(JSON.stringify(result.problems));
		expect(result.request.settings).toMatchObject({
			accept: ["html", "png"],
			maxFileBytes: 1_572_864,
			delayMs: 250,
			depth: null,
			headers: [{ name: "X-Check", value: "a:b" }],
			exclude: ["/a/", "*.zip"],
		});
		// The server's reader takes everything but these, which the server handles itself.
		const others = { startUrls: result.request.startUrls, headers: [], browser: undefined, keepLogins: undefined };
		const raw = Object.entries({ ...result.request.settings, ...others }).filter(([, value]) => value !== undefined);
		const places = { outputDir: "", browser: { name: "", path: "" } };
		expect(parseMirrorOptions(Object.fromEntries(raw), places)).toMatchObject({ delayMs: 250, depth: null });
	});

	it("says what is wrong, and never takes it for nothing", () => {
		expect(getProblem("depth", "3o")).toBe("This must be a whole number from 0 to 1,000,000.");
		expect(getProblem("concurrency", "2.5")).toContain("whole number from 1 to 32");
		expect(getProblem("timeoutMs", "0.5")).toBe("This must be a number from 1 to 3,600.");
		expect(getProblem("maxFileBytes", "big", "mirror")).toContain("50 MB");
		expect(getProblem("accept", " , ", "mirror")).toContain("png, jpg");
	});

	it("finds every mistake at once", () => {
		const result = parse({ depth: "x", waitMs: "y" }, "check", "");
		expect(result.valid ? [] : result.problems.map(({ field }) => field)).toEqual(["startUrls", "depth", "waitMs"]);
	});

	it("doesn't repeat a secret in a message", () => {
		expect(getProblem("cookies", "\na=1\n\nhunter2")).toBe("Line 4 needs a name and a value, such as session=abc123.");
		const result = parse({}, "check", "good.test\r\n\r\nb.test\nftp://me:hunter2@site.test");
		expect(JSON.stringify(result)).toContain('"moreStartUrls","message":"Line 3 isn\'t');
		expect(JSON.stringify(result)).not.toContain("hunter2");
	});

	it("limits the number of addresses", () => {
		expect(parse({}, "check", "\na.test")).toMatchObject({ problems: [{ field: "startUrls" }] });
		expect(parse({}, "check", "a.test\n".repeat(21))).toMatchObject({ problems: [{ field: "moreStartUrls" }] });
	});
});

describe("parseAddresses", () => {
	it("adds what people leave out", () => {
		const text = " site.test/a \r\n\nlocalhost:3000\n127.0.0.1:80/x\nsite.test:8080\nhttp://a.test\nmailto:me@a.test";
		expect(parseAddresses(text)).toEqual([
			"https://site.test/a",
			"http://localhost:3000",
			"http://127.0.0.1:80/x",
			"https://site.test:8080",
			"http://a.test",
			"mailto:me@a.test",
		]);
	});

	it("tells the user's own network from the internet", () => {
		const own = ["router/x", "nas.local:50", "10.0.0.5", "172.31.0.1", "192.168.1.1:81/a", "169.254.1.1", "[fd12::1]"];
		expect(parseAddresses(own.join("\n"))).toEqual(own.map((text) => `http://${text}`));
		const others = ["10.example.com", "172.32.0.1", "192.169.1.1", "local.example.com", "[2001:db8::1]"];
		expect(parseAddresses(others.join("\n"))).toEqual(others.map((text) => `https://${text}`));
	});
});

describe("getFormValues", () => {
	it("shows sizes and times as people write them, without a loss", () => {
		const settings = { ...defaults.mirror, maxFileBytes: 100_000_001, timeoutMs: 1500 };
		expect(getFormValues("mirror", settings)).toMatchObject({
			maxTotalBytes: "5 GB",
			maxFileBytes: "100000001",
			timeoutMs: "1.5",
		});
	});

	it("gives the names of secret settings, so that only the values are missing", () => {
		const secrets = { hasUserAgent: true, headerNames: ["x-a", "x-b"], cookieNames: ["c"], hasLogin: false };
		const values = getFormValues("check", defaults.check, secrets);
		expect(values).toMatchObject({ headers: "x-a: \nx-b: ", cookies: "c=", userAgent: "" });
		expect(parse(values).valid).toBe(false);
		expect(needsSecrets(makeJobView({ secretSettings: secrets }))).toBe(true);
		expect(needsSecrets(makeJobView())).toBe(false);
	});
});

describe("makeRepeatRequest", () => {
	it("updates a copy in its folder, and writes a new report for a check or a copy that never was", () => {
		expect(makeRepeatRequest(makeJobView({ mode: "mirror", hasResult: true })).output).toEqual({ job: "job1" });
		expect(makeRepeatRequest(makeJobView({ mode: "mirror" }))).not.toHaveProperty("output");
		expect(makeRepeatRequest(makeJobView({ hasResult: true }))).not.toHaveProperty("output");
	});
});

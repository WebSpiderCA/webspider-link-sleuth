import type { RunConfig } from "../types/commandLine";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { getRunCfg } from "./commandConfig";
import { parseCmdArgs } from "./commandLine";
import { CHECK_DEFAULTS, MIRROR_DEFAULTS } from "./optionLimits";

const URL = "https://example.com/";
const NOW = new Date(2026, 0, 2, 3, 4, 5);
const BROWSER = { name: "Chrome", path: "chrome.exe" };

let folder: string;

beforeAll(() => {
	folder = mkdtempSync(join(tmpdir(), "webspider-config-"));
});

afterAll(() => {
	rmSync(folder, { recursive: true, force: true });
});

/** Get the settings of a command line. */
function getConfig(...args: string[]): RunConfig {
	const commandLine = parseCmdArgs(args);
	if (commandLine.kind !== "run") throw new Error("It isn't a run.");
	return getRunCfg(commandLine, { cwd: folder, now: NOW, getBrowser: () => BROWSER });
}

/** Write a file and get its path. */
function write(name: string, content: string): string {
	writeFileSync(join(folder, name), content);
	return join(folder, name);
}

describe("getRunCfg", () => {
	it("gives a check its defaults and a new folder", () => {
		expect(getConfig("check", URL)).toEqual({
			command: "check",
			output: { isJson: false, isQuiet: false, isVerbose: false },
			failOnBroken: false,
			options: {
				...CHECK_DEFAULTS,
				startUrls: [URL],
				browser: BROWSER,
				outputDir: join(folder, "webspider-out", "check-example.com-20260102-030405"),
			},
		});
	});

	it("gives every option of a check to it", () => {
		const args =
			"--depth 1 -c 2 --delay 3 --timeout 4000 --wait 5 --max-urls 6 --include i --exclude e --same-domain " +
			"--ignore-robots --ignore-https-errors --block-media --headed --lang fr --user-agent ua --header a:b " +
			"--cookie c=d --no-external --no-anchors --check-mailto --fail-on-broken --quiet --verbose --json -o out --profile p";

		expect(getConfig("check", URL, ...args.split(" "))).toEqual({
			command: "check",
			output: { isJson: true, isQuiet: true, isVerbose: true },
			failOnBroken: true,
			options: {
				startUrls: [URL],
				depth: 1,
				concurrency: 2,
				delayMs: 3,
				timeoutMs: 4000,
				waitMs: 5,
				maxUrls: 6,
				include: ["i"],
				exclude: ["e"],
				sameDomain: true,
				ignoreRobots: true,
				ignoreHttpsErrors: true,
				blockMedia: true,
				hasWindow: true,
				lang: "fr",
				userAgent: "ua",
				headers: { a: "b" },
				cookies: [{ name: "c", value: "d" }],
				noExternal: true,
				checkAnchors: false,
				checkMailto: true,
				browser: BROWSER,
				outputDir: resolve(folder, "out"),
				profileDir: resolve(folder, "p"),
			},
		});
	});

	it("gives every option of a mirror to it", () => {
		const args =
			"--no-parent --span-hosts --accept png,jpg --accept gif --reject zip --no-convert-links --no-host-dirs " +
			"--skip-existing --max-size 1k --max-total-size 1m";

		expect(getConfig("mirror", URL).options).toMatchObject(MIRROR_DEFAULTS);
		expect(getConfig("mirror", URL, ...args.split(" ")).options).toMatchObject({
			noParent: true,
			spanHosts: true,
			accept: ["png", "jpg", "gif"],
			reject: ["zip"],
			convertLinks: false,
			hostFolders: false,
			skipExisting: true,
			maxFileBytes: 1024,
			maxTotalBytes: 1024 ** 2,
		});
	});

	it("adds what is in files, before what is on the command line", () => {
		const { options } = getConfig(
			"check",
			URL,
			...["--url-file", write("urls", "https://example.org/"), "--cookie-file", write("cookies", "a=1\nb=2")],
			...["--header", "X-A: line", "--header-file", write("headers", "X-A: file\nX-B: file")],
		);

		expect(options.startUrls).toEqual([URL, "https://example.org/"]);
		expect(options.headers).toEqual({ "x-a": "line", "x-b": "file" });
		expect(options.cookies.map(({ name }) => name)).toEqual(["a", "b"]);
	});

	it("refuses an address where a path belongs, and doesn't repeat its login", () => {
		const addresses = [
			...["ann:s3cret@example.com", "a:s3/cr et@example.com", "//ann:s3cret@h", "https://ann:s3cret@h/"],
			...["./ann:s3cret@h", "out/ann:s3cret@h", "C:\\out\\ann:s3cret@h", "C:/out/https://ann:s3cret@h"],
			...[":s3cret@h", "out/:s3cret@h", "ann:/s3cret@h", "ann:/s3/cr/et@h", "//ann:/s3cret@h"],
			...["out/ann:s3/cret@h", "out/ann:/s3cret@h", "C:\\out\\ann:s3\\cret@h"],
		];
		for (const name of ["output", "profile", "browser", "header-file", "cookie-file", "url-file"]) {
			for (const address of addresses) {
				const message = new RegExp(`^--${name} needs a value: <.+>\\. What it got looks like an address\\.$`);
				expect(() => getConfig("check", URL, `--${name}`, address), address).toThrow(message);
			}
		}
		for (const path of ["C:\\me@home\\out", "C:/me@home/out", "../me@home", "a@b", "./a:b", "me@home/a:b"]) {
			expect(() => getConfig("check", URL, "--output", path), path).not.toThrow();
		}
	});

	it("doesn't repeat the login in a pattern that is wrong", () => {
		for (const name of ["include", "exclude"]) {
			for (const login of ["ann:s3cret@", "https://ann:s3cret@"]) {
				const run = (): RunConfig => getConfig("check", URL, `--${name}`, `re:${login}example.com/(`);
				expect(run).toThrow(/example\.com\/\(" isn't valid\. .+: Unterminated group\.$/);
				expect(run).not.toThrow("s3cret");
			}
		}
	});

	it("names the option that is wrong", () => {
		const cases: [args: string[], message: string][] = [
			[["check"], 'Which site? Give its address, as in "webspider check https://example.com/".'],
			[["check", "example.com"], "Start addresses must be whole web addresses"],
			[
				["check", "--url-file", write("addresses", "example.com")],
				"Start addresses (also those in --url-file) must be whole web addresses",
			],
			[["check", URL, "--wait", "x"], '--wait must be a whole number of milliseconds from 0 to 3600000, not "x".'],
			[["mirror", URL, "--max-size", "0"], '--max-size must be a size such as 500k, 100m or 2g, not "0".'],
			[["check", URL, "--header", "x"], '--header must look like "Name: value".'],
			[["check", URL, "--header-file", write("bad", "x")], '--header-file must look like "Name: value".'],
			[
				["check", URL, "--header", "a:b", "--header-file", write("bad", "x")],
				'--header or --header-file must look like "Name: value".',
			],
			[["check", URL, "--cookie-file", join(folder, "gone")], "--cookie-file can't use the file"],
			[["check", URL, "--profile", write("file", "")], "is a file. Give a folder."],
		];
		for (const [args, message] of cases) expect(() => getConfig(...args), args.join(" ")).toThrow(message);
	});
});

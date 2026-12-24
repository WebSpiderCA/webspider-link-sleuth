import { describe, expect, it } from "vitest";

import { parseCmdArgs } from "./commandLine";

const URL = "https://example.com/";

describe("parseCmdArgs", () => {
	it("reads the command, its options and the addresses, in any order", () => {
		const args = ["check", "-d", "2", URL, "--quiet", "--include=a", "https://example.org/", "--include", "b"];

		expect(parseCmdArgs(args)).toEqual({
			kind: "run",
			command: "check",
			addresses: [URL, "https://example.org/"],
			flags: new Map([
				["depth", ["2"]],
				["quiet", []],
				["include", ["a", "b"]],
			]),
		});
	});

	it("takes the last value of an option that can't be repeated", () => {
		expect(parseCmdArgs(["check", URL, "--depth", "1", "--depth", "2"])).toMatchObject({
			flags: new Map([["depth", ["2"]]]),
		});
	});

	it("takes everything after -- as addresses", () => {
		expect(parseCmdArgs(["check", "--", "--quiet"])).toMatchObject({ addresses: ["--quiet"], flags: new Map() });
	});

	it("shows the help and the version", () => {
		for (const args of [[], ["--help"], ["-h"], ["help"]]) {
			expect(parseCmdArgs(args)).toEqual({ kind: "help", topic: null });
		}
		for (const args of [
			["help", "mirror"],
			["mirror", "-h"],
			["mirror", URL, "--dept", "--help"],
		]) {
			expect(parseCmdArgs(args)).toEqual({ kind: "help", topic: "mirror" });
		}
		for (const word of ["--version", "-v", "version"]) expect(parseCmdArgs([word])).toEqual({ kind: "version" });
	});

	it("reads the app's options", () => {
		expect(parseCmdArgs(["gui", "--port", "8080", "--no-open"])).toEqual({
			kind: "run",
			command: "gui",
			addresses: [],
			flags: new Map([
				["port", ["8080"]],
				["no-open", []],
			]),
		});
		expect(parseCmdArgs(["gui", "-h"])).toEqual({ kind: "help", topic: "gui" });
	});

	it("says what is wrong in one sentence with a way out", () => {
		const cases: [args: string[], message: string][] = [
			[["chekc", URL], 'There is no command "chekc". Did you mean check?'],
			[["help", "miror"], 'There is no command "miror". Did you mean mirror?'],
			[["--quiet", "check"], "The first word must be a command"],
			[["check", "--timeuot", "5"], 'There is no option "--timeuot". Did you mean --timeout?'],
			[["check", "-x"], 'There is no option "-x". See "webspider check --help".'],
			[["check", "--no-parent"], '--no-parent is an option of "webspider mirror", not of "webspider check".'],
			[["check", "--max-size", "5m"], '--max-size is an option of "webspider mirror"'],
			[["check", "--port", "1"], '--port is an option of "webspider gui", not of "webspider check".'],
			[["gui", "--depth", "1"], '--depth is an option of "webspider check", not of "webspider gui".'],
			[["check", "--quiet=yes"], "--quiet is a switch: it takes no value."],
			[["check", "--depth"], "--depth needs a value: <n>."],
			[["check", "--output="], "--output needs a value: <folder>."],
			[["check", "--output", " "], "--output needs a value: <folder>."],
			[
				["check", "--output", "--quiet"],
				'--output needs a value: <folder>. When the value starts with a "-", write --output=<value>.',
			],
		];
		for (const [args, message] of cases) expect(() => parseCmdArgs(args), args.join(" ")).toThrow(message);
	});

	it("takes a value that starts with a dash after an equals sign, and a negative number", () => {
		expect(parseCmdArgs(["check", "--output=-odd", "--depth", "-1"])).toMatchObject({
			flags: new Map([
				["output", ["-odd"]],
				["depth", ["-1"]],
			]),
		});
	});
});

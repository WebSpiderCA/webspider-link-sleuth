import { describe, expect, it } from "vitest";

import { APP_NAME, VERSION } from "./appInfo";
import { COMMAND_NAMES, getCommandFlags } from "./commandFlags";
import { renderHelp } from "./commandHelp";

/** Printable ASCII and line ends: an old Windows terminal garbles the rest. */
const ASCII_PATTERN = /^[\x20-\x7e\n]*$/;

describe("renderHelp", () => {
	it("fits in 80 columns of plain text", () => {
		for (const topic of [null, ...COMMAND_NAMES]) {
			const help = renderHelp(topic);
			expect(help.split("\n").filter((line) => line.length > 80)).toEqual([]);
			expect(help).toMatch(ASCII_PATTERN);
			expect(help.startsWith(`${APP_NAME} ${VERSION}\n`)).toBe(true);
		}
	});

	it("explains every option of the command, and none of another", () => {
		for (const command of COMMAND_NAMES) {
			const shown = [...renderHelp(command).matchAll(/^ {2}(?:-\w, | {4})--([\w-]+)/gm)].map(([, name]) => name);
			expect(shown.sort()).toEqual(
				getCommandFlags(command)
					.map(({ name }) => name)
					.sort(),
			);
		}
	});

	it("shows the defaults of each command", () => {
		const [check, mirror] = COMMAND_NAMES.map((command) => renderHelp(command).replace(/\n +/g, " "));

		expect(check).toContain("which is 0 itself (default: no limit)");
		expect(mirror).toContain("which is 0 itself (default: 5)");
		expect(mirror).toContain("such as 500k or 50m (default: 100 MB)");
		expect(mirror).toContain("such as 500m or 20g (default: 5.00 GB)");
		expect(check).toContain("two requests to one site (default: 100)");
	});

	it("gives no example that Git Bash on Windows changes: it takes an argument that starts with a slash for a path", () => {
		for (const topic of [null, ...COMMAND_NAMES]) expect(renderHelp(topic)).not.toMatch(/webspider .*[ =]\/\w/);
		expect(renderHelp("check")).toContain('--exclude "*/calendar/*" --fail-on-broken');
	});

	it("shows the app, which takes no address", () => {
		expect(renderHelp(null)).toMatch(/^ {2}webspider gui {2,}Do both in an app/m);
		const help = renderHelp("gui");
		expect(help).toContain("webspider gui [options]");
		expect(help).not.toContain("<address>");
		expect(help).toMatch(/Exit codes:\n {2}0 .+Ctrl\+C.+\n {2}2 .+\n {2}3 .+\n {2}130 /);
	});

	it("says what the exit codes are, and how to keep secrets off the command line", () => {
		expect(renderHelp("check")).toMatch(
			/Exit codes:\n {2}0 .+\n {2}1 .+--fail-on-broken\n {2}2 .+\n {2}3 .+\n {2}130 /,
		);
		expect(renderHelp("mirror")).not.toContain("--fail-on-broken");
		expect(renderHelp("mirror")).toContain("Other users of this computer can see what is on a command line");
	});
});

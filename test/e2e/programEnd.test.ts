import type { MirrorManifest } from "../../src/types/mirror";
import type { CheckReport } from "../../src/types/report";
import type { ProgramResult, TerminalProgram } from "../fixtures/commandLine";
import type { FixtureSite } from "../fixtures/fixtureSite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startInTerminal } from "../fixtures/commandLine";
import { startFixtureSite } from "../fixtures/fixtureSite";
import { findProcesses } from "../fixtures/processes";
import { makePage } from "../fixtures/sampleSite";

/** Longer than any test: the page never answers. */
const NEVER_MS = 600_000;
/** Longer than the program takes for one Ctrl+C that arrives twice. */
const SECOND_PRESS_MS = 700;
const WAIT = { timeout: 30_000, interval: 50 };
/** Makes the program's browser stay open when it is asked to close. */
const STUCK_BROWSER = {
	NODE_OPTIONS: `--import=${new URL("../fixtures/stuckBrowser.ts", import.meta.url).href}`,
};

/** Makes the program fail in a place that nothing handles, once there is a file with this name in its folder. */
const LATE_ERROR = { NODE_OPTIONS: `--import=${new URL("../fixtures/lateError.ts", import.meta.url).href}` };
const LATE_ERROR_FILE = "throw-now";

let folder: string;
let site: FixtureSite;

beforeEach(async () => {
	folder = mkdtempSync(join(tmpdir(), "webspider-cancel-"));
	site = await startFixtureSite();
	site.add("/", makePage("Home", '<a href="/slow">Slow</a>'));
	site.add("/slow", { delayMs: NEVER_MS });
});

afterEach(async () => {
	await site.close();
	rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
});

/** Start a command, and wait until it hangs on the slow page. */
async function startRun(command: string, env: Record<string, string> = {}): Promise<TerminalProgram> {
	const args = [command, site.getUrl("/"), "-o", "out", "--delay", "0", "--timeout", String(NEVER_MS)];
	const program = startInTerminal(args, folder, env);
	await program.waitForText(command === "check" ? "Checking" : "Saving");
	await vi.waitFor(() => expect(site.getRequests("/slow")).not.toEqual([]), WAIT);
	return program;
}

/** Read a JSON file of the result. */
function readResult<T>(name: string): T {
	return JSON.parse(readFileSync(join(folder, "out", name), "utf8")) as T;
}

/** Check that no browser of the program still runs. */
async function expectNoBrowser(): Promise<void> {
	await vi.waitFor(async () => expect(await findProcesses(folder)).toEqual([]), WAIT);
}

/** Check that the program said it was cancelled, and that no browser of it still runs. */
async function expectCancelled({ exitCode, stderr }: ProgramResult): Promise<void> {
	expect(exitCode).toBe(130);
	expect(stderr).toContain("Stopping. Anything found so far will be written.");
	await expectNoBrowser();
}

describe("Ctrl+C", () => {
	it("ends a check, closes its browser and still writes the report", async () => {
		const program = await startRun("check");
		// Otherwise finding none at the end proves nothing.
		expect(await findProcesses(folder)).not.toEqual([]);
		program.pressCtrlC();
		const result = await program.result;

		await expectCancelled(result);
		expect(result.stdout).toContain("The check was cancelled before it was done.");
		const { summary } = readResult<CheckReport>("report.json");
		expect(summary).toMatchObject({ stopReason: "cancelled", ok: 1, unchecked: 1, broken: 0 });
	});

	it("ends a mirror, closes its browser and keeps what was saved", async () => {
		const program = await startRun("mirror");
		program.pressCtrlC();

		await expectCancelled(await program.result);
		const manifest = readResult<MirrorManifest>("mirror.json");
		expect(manifest).toMatchObject({ state: "unfinished", stopReason: "cancelled", summary: { pages: 1 } });
	});

	it("leaves no browser when it comes while that is starting", async () => {
		const program = startInTerminal(["check", site.getUrl("/"), "-o", "out"], folder);
		await program.waitForText("Starting the browser");
		program.pressCtrlC();

		await expectCancelled(await program.result);
	});

	it("ends the program at once the second time, its browser too", async () => {
		const program = await startRun("check", STUCK_BROWSER);
		program.pressCtrlC();
		await program.waitForText("Stopping");
		await new Promise((resolve) => setTimeout(resolve, SECOND_PRESS_MS));
		program.pressCtrlC();
		const result = await program.result;

		await expectCancelled(result);
		expect(result.stdout).not.toContain("Check ended early");
	});

	it("ends the program, and a browser that doesn't close, after the first time as well", async () => {
		const program = await startRun("check", STUCK_BROWSER);
		program.pressCtrlC();
		const result = await program.result;

		await expectCancelled(result);
		expect(result.stderr).toContain("WARN: The browser didn't close within 15 seconds.");
		expect(readResult<CheckReport>("report.json").summary.stopReason).toBe("cancelled");
	});
});

describe("an error that nothing handles", () => {
	it("ends the program with 3, which isn't the code for broken links, and its browser too", async () => {
		const program = await startRun("check", LATE_ERROR);
		writeFileSync(join(folder, LATE_ERROR_FILE), "");
		const { exitCode, stderr } = await program.result;

		expect(exitCode).toBe(3);
		expect(stderr).toContain("ERROR: Something went wrong that shouldn't.");
		expect(stderr).toMatch(/^Error: Late$/m);
		await expectNoBrowser();
	});
});

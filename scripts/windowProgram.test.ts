import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PROJECT_ROOT } from "./bundles";
import { runWindow } from "./windowProgram";

/** Longer than `CancelSignals` takes two signals for one. */
const NEXT_PRESS_MS = 700;
const WAIT = { timeout: 10_000, interval: 20 };

let dir: string;
let source: EventEmitter;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "webspider-window-"));
	source = new EventEmitter();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(dir, { recursive: true, force: true });
});

/** Run a script in Node, in the place of Electron. `note` in it writes a text to a file. */
async function runScript(script: string): Promise<number> {
	const path = join(dir, "window.cjs");
	const notePath = JSON.stringify(join(dir, "note.txt"));
	writeFileSync(path, `const note = (text) => require("node:fs").writeFileSync(${notePath}, text);\n${script}`);
	return runWindow(process.execPath, [path], source as unknown as NodeJS.Process);
}

/** Get what the script noted, or null when it hasn't yet. */
function getNote(): string | null {
	const path = join(dir, "note.txt");
	return existsSync(path) ? readFileSync(path, "utf8") : null;
}

describe("runWindow", () => {
	it("starts the program with the project's folder, and passes its exit code on", async () => {
		expect(await runScript("note(process.argv.at(-1)); process.exitCode = 3;")).toBe(3);
		expect(getNote()).toBe(PROJECT_ROOT);
		expect(await runScript("")).toBe(0);
	});

	it("tells the program at the first Ctrl+C, and lets it end by itself", async () => {
		const exitCode = runScript('process.on("message", (text) => { note(text); process.disconnect(); });');
		source.emit("SIGINT");
		expect(await exitCode).toBe(0);
		expect(getNote()).toBe("end");
	});

	it("ends the program at the second one, and says that it was cancelled", async () => {
		const exitCode = runScript('process.on("message", note);');
		source.emit("SIGINT");
		await vi.waitFor(() => expect(getNote()).toBe("end"), WAIT);
		await new Promise((resolve) => setTimeout(resolve, NEXT_PRESS_MS));
		source.emit("SIGINT");
		expect(await exitCode).toBe(130);
	});

	// Windows gives a program that was killed an exit code.
	it.skipIf(process.platform === "win32")("doesn't call it cancelled when something else ended it", async () => {
		expect(await runScript('process.kill(process.pid, "SIGKILL"); setTimeout(() => undefined, 10_000);')).toBe(3);
	});

	it("fails when the program can't be started", async () => {
		await expect(runWindow(join(dir, "none"), [], source as unknown as NodeJS.Process)).rejects.toThrow("ENOENT");
	});
});

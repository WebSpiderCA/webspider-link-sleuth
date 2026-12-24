import type { CheckReport } from "../../src/types/report";
import type { ProgramResult, TerminalProgram } from "../fixtures/commandLine";
import type { FixtureSite } from "../fixtures/fixtureSite";
import type { Browser, Page } from "playwright-core";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright-core";

import { PROJECT_ROOT } from "../../scripts/bundles";
import { getBrowserPath } from "../../src/lib/browserFinder";
import { PROGRAM_PATH, startInTerminal } from "../fixtures/commandLine";
import { startFixtureSite } from "../fixtures/fixtureSite";
import { findProcesses, PROGRAM_TEST_MS, waitForNoProcesses } from "../fixtures/processes";
import { makePage } from "../fixtures/sampleSite";

/** Longer than any test: the page never answers. */
const NEVER_MS = 600_000;
const WAIT = { timeout: 30_000, interval: 50 };
/** What the program says once it is ready. */
const READY_TEXT = "To end the app, press Ctrl+C.";
const SECRET_NAME = "webspider-secret";

let browser: Browser;
/** A copy of `bin/` and nothing else. It is in the project's folder, where Node finds the installed packages. */
let programFolder: string;
let folder: string;
let site: FixtureSite;
let program: TerminalProgram | null;

beforeAll(async () => {
	browser = await chromium.launch({ executablePath: getBrowserPath("auto") });
	programFolder = mkdtempSync(join(PROJECT_ROOT, ".tmp-gui-"));
	cpSync(dirname(PROGRAM_PATH), join(programFolder, "bin"), { recursive: true });
	writeFileSync(join(programFolder, "package.json"), '{ "type": "module" }');
});

afterAll(async () => {
	await browser?.close();
	rmSync(programFolder, { recursive: true, force: true, maxRetries: 5 });
});

beforeEach(async () => {
	folder = mkdtempSync(join(tmpdir(), "webspider-gui-"));
	// Chrome on Windows doesn't start for a user without it.
	mkdirSync(join(folder, "AppData/Local"), { recursive: true });
	site = await startFixtureSite();
	program = null;
});

afterEach(async () => {
	program?.pressCtrlC();
	await program?.result;
	await site.close();
	rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
});

/**
 * Start the app, with the test's folder as the user's home folder, and wait until it is ready.
 * @param args Its options
 * @param env Variables it gets besides this program's own
 * @return A promise that resolves to the program
 */
async function startGui(
	args: readonly string[] = ["--no-open"],
	env: Record<string, string> = {},
): Promise<TerminalProgram> {
	const home = { HOME: folder, USERPROFILE: folder };
	const programPath = join(programFolder, "bin/webspider.js");
	program = startInTerminal(["gui", ...args], folder, { ...home, ...env }, programPath);
	await program.waitForText(READY_TEXT);
	return program;
}

/** Press Ctrl+C, and wait until the program has ended. */
async function endGui(): Promise<ProgramResult> {
	if (!program) throw new Error("The app wasn't started.");
	program.pressCtrlC();
	const { result } = program;
	program = null;
	return result;
}

/** Open an address in a new window, and wait until the app's page has the session's secret. */
async function openConnected(address: string): Promise<Page> {
	const page = await (await browser.newContext()).newPage();
	await page.goto(address);
	// Not with Playwright's own wait: the page's rules don't let it run.
	await vi.waitFor(async () => {
		expect(await page.evaluate((name) => sessionStorage.getItem(name), SECRET_NAME)).not.toBeNull();
	}, WAIT);
	return page;
}

describe("webspider gui", () => {
	it("runs from its own folder alone, and prints one address that connects a page once", async () => {
		const address = await (await startGui()).waitForLine();
		expect(address).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/#start=[\w-]{43}$/);
		const page = await openConnected(address);
		expect(await page.title()).not.toBe("");

		const second = await (await browser.newContext()).newPage();
		const reply = second.waitForResponse(/\/api\/session$/);
		await second.goto(address);
		expect((await reply).status()).toBe(403);

		const { exitCode, stdout, stderr } = await endGui();
		expect(exitCode).toBe(0);
		expect(stdout.trim()).toBe(address);
		expect(stderr).toContain("It works once, within 10 minutes.");
		expect(stderr).not.toContain("#start");
	});

	it(
		"ends its jobs on Ctrl+C: their reports are written, and no browser is left",
		{ timeout: PROGRAM_TEST_MS },
		async () => {
			site.add("/", makePage("Home", '<a href="/slow">Slow</a>'));
			site.add("/slow", { delayMs: NEVER_MS });
			const page = await openConnected(await (await startGui()).waitForLine());
			const body = { mode: "check", startUrls: [site.getUrl("/")], settings: { delayMs: 0, timeoutMs: NEVER_MS } };
			const status = await page.evaluate(
				async ([text, name]) => {
					const headers = {
						Authorization: `Bearer ${sessionStorage.getItem(name) ?? ""}`,
						"Content-Type": "application/json",
					};
					return (await fetch("/api/jobs", { method: "POST", headers, body: text })).status;
				},
				[JSON.stringify(body), SECRET_NAME],
			);
			expect(status).toBe(201);
			await vi.waitFor(() => expect(site.getRequests("/slow")).not.toEqual([]), WAIT);
			expect(await findProcesses(folder)).not.toEqual([]);

			expect((await endGui()).exitCode).toBe(0);
			const [name] = readdirSync(join(folder, "WebSpiderOut")).filter((entry) => entry.startsWith("check-"));
			const report = readFileSync(join(folder, "WebSpiderOut", name, "report.json"), "utf8");
			expect((JSON.parse(report) as CheckReport).summary).toMatchObject({ stopReason: "cancelled", ok: 1 });
			await waitForNoProcesses(folder);
		},
	);

	it("ends with 3 when its port is in use, and leaves nothing running", async () => {
		const other = createServer();
		await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
		const { port } = other.address() as { port: number };
		try {
			await expect(startGui(["--no-open", "--port", String(port)])).rejects.toThrow("another program uses it");
			expect((await program?.result)?.exitCode).toBe(3);
			program = null;
		} finally {
			other.close();
		}
	});

	// Elsewhere, the program that opens an address can't be replaced for a test.
	describe.skipIf(process.platform !== "linux")("with the user's browser", () => {
		/** Put a program in the place of the one that opens addresses. */
		function mockOpener(script: string): Record<string, string> {
			const dir = join(folder, "programs");
			mkdirSync(dir);
			writeFileSync(join(dir, "xdg-open"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
			return { PATH: `${dir}${delimiter}${process.env.PATH ?? ""}` };
		}

		it("opens it without showing the code to the computer's other users", async () => {
			await startGui([], mockOpener(`echo "$@" > "${join(folder, "opened")}"`));
			const opened = readFileSync(join(folder, "opened"), "utf8").trim();
			expect(opened).toMatch(/^file:\/\/\/.+\/start-\d+\.html$/);

			const page = await openConnected(opened);
			expect(page.url()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
			expect(await endGui()).toMatchObject({ exitCode: 0, stdout: "" });
			expect(() => readFileSync(fileURLToPath(opened))).toThrow("ENOENT");
		});

		it("prints the address when no browser can be opened", async () => {
			const { waitForLine } = await startGui([], mockOpener("exit 3"));
			expect(await waitForLine()).toContain("/#start=");
			const { stderr } = await endGui();
			expect(stderr).toContain("WARN: Your browser can't be opened");
			expect(stderr).not.toContain("#start");
		});
	});
});

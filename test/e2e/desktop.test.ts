import type { CheckReport } from "../../src/types/report";
import type { DesktopApp } from "../fixtures/desktopApp";
import type { FixtureSite } from "../fixtures/fixtureSite";

import { spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PROJECT_ROOT } from "../../scripts/bundles";
import { findElectron } from "../../scripts/electronProgram";
import { startInTerminal } from "../fixtures/commandLine";
import {
	getElectronArgs,
	getHomeEnv,
	getSettingsArg,
	getSkipReason,
	SECRET_NAME,
	startDesktopApp,
	WAIT,
} from "../fixtures/desktopApp";
import { startFixtureSite } from "../fixtures/fixtureSite";
import { findProcesses } from "../fixtures/processes";
import { makePage } from "../fixtures/sampleSite";

/** Longer than any test: the page never answers. */
const NEVER_MS = 600_000;
const OUTPUT_NAME = "WebSpiderOut";
/** How long a program in a terminal may take to begin. */
const TERMINAL_MS = 90_000;
const TERMINAL_TEST_MS = 150_000;
/** What `getSeen` has for closing the app while one job runs. */
const END_QUESTION = { message: "A check or copy is still running.", buttons: ["Quit", "Keep running"] };

const skipReason = getSkipReason();
let home: string;
let site: FixtureSite;
let desktop: DesktopApp | null;

beforeEach(async () => {
	home = mkdtempSync(join(tmpdir(), "webspider-desktop-"));
	site = await startFixtureSite();
	desktop = null;
});

afterEach(async () => {
	if (desktop) {
		// Whatever still runs may stop.
		await desktop.setAnswer(0).catch(() => undefined);
		await desktop.closeWindow();
		await desktop.waitForEnd().catch(() => desktop?.getProcess().kill("SIGKILL"));
	}
	await site.close();
	rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/** Start the app with the test's home folder. */
async function start(): Promise<DesktopApp> {
	desktop = await startDesktopApp(home);
	return desktop;
}

/** Start a check of the fixture site. */
async function startCheck(settings: Record<string, unknown> = {}): Promise<string> {
	const body = { mode: "check", startUrls: [site.getUrl("/")], settings: { delayMs: 0, ...settings } };
	const { status, value } = await desktop!.send("/api/jobs", body);
	expect(status).toBe(201);
	return (value.job as { id: string }).id;
}

/** Start a check that doesn't end by itself, and wait until it is in the middle. */
async function startLongCheck(): Promise<void> {
	site.add("/", makePage("Home", '<a href="/slow">Slow</a>'));
	site.add("/slow", { delayMs: NEVER_MS });
	await startCheck({ timeoutMs: NEVER_MS });
	await vi.waitFor(() => expect(site.getRequests("/slow")).not.toEqual([]), WAIT);
}

/** Read the report of the only check. */
function readReport(): CheckReport {
	const [name] = readdirSync(join(home, OUTPUT_NAME)).filter((entry) => entry.startsWith("check-"));
	return JSON.parse(readFileSync(join(home, OUTPUT_NAME, name, "report.json"), "utf8")) as CheckReport;
}

/** Start Electron with the app, without Playwright, and wait until it has ended. */
async function runElectron(args: readonly string[] = []): Promise<{ exitCode: number | null; stderr: string }> {
	const child = spawn(findElectron() ?? "", [...args, ...getElectronArgs(home)], {
		env: getHomeEnv(home),
	});
	let stderr = "";
	child.stderr.setEncoding("utf8").on("data", (text: string) => (stderr += text));
	const exitCode = await new Promise<number | null>((resolve, reject) => {
		child.once("error", reject);
		child.once("close", resolve);
	});
	return { exitCode, stderr };
}

/** Write a script for Electron that prints error boxes in place of showing them, and does what a test adds. */
function writeStub(more = ""): string {
	const path = join(home, "stub.cjs");
	const code = 'require("electron").dialog.showErrorBox = (title, text) => console.error(`BOX ${title}: ${text}`);';
	writeFileSync(path, code + more);
	return path;
}

/** Get the full paths of all files in a folder. */
function listFiles(folder: string): string[] {
	const paths = readdirSync(folder, { recursive: true, encoding: "utf8" }).map((name) => join(folder, name));
	return paths.filter((path) => statSync(path, { throwIfNoEntry: false })?.isFile());
}

if (skipReason !== null) console.warn(`The desktop window isn't tested: ${skipReason}.`);

describe.skipIf(skipReason !== null)(
	`the desktop window${skipReason === null ? "" : ` (skipped: ${skipReason})`}`,
	() => {
		it("shows the app's page, connected, with nothing of Node or Electron in it", async () => {
			const app = await start();
			expect(app.getPage().url()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
			expect(await app.getPage().title()).toBe("WebSpider Link Sleuth");
			const found = await app.getPage().evaluate(() => {
				const names = ["require", "process", "module", "Buffer", "electron", "webspider"];
				return names.filter((name) => name in globalThis);
			});
			expect(found).toEqual([]);

			const window = await app.getApp().browserWindow(app.getPage());
			const state = await window.evaluate((win) => ({
				isVisible: win.isVisible(),
				// Not in Electron's types. It says what the page really got.
				preferences: (
					win.webContents as unknown as { getLastWebPreferences: () => Record<string, unknown> }
				).getLastWebPreferences(),
			}));
			expect(state.isVisible).toBe(true);
			expect(state.preferences).toMatchObject({
				contextIsolation: true,
				sandbox: true,
				webSecurity: true,
				nodeIntegration: false,
				webviewTag: false,
			});
			expect(state.preferences.preload ?? null).toBeNull();
		});

		it("checks a site, and keeps the session's secret off the disk and out of what it prints", async () => {
			site.add("/", makePage("Home", '<a href="/gone">Gone</a>'));
			const app = await start();
			const id = await startCheck();
			await vi.waitFor(async () => {
				const { value } = await app.send(`/api/jobs/${id}`);
				expect(value.job).toMatchObject({ status: "finished", hasResult: true });
			}, WAIT);
			expect(readReport().summary).toMatchObject({ ok: 1, broken: 1 });

			const secret = await app.getPage().evaluate((name) => sessionStorage.getItem(name) ?? "", SECRET_NAME);
			expect(secret).toHaveLength(43);
			await app.closeWindow();
			expect(await app.waitForEnd()).toBe(0);
			// Chromium has "ERROR" lines of its own on Linux. Nobody was asked: no job was running.
			expect(app.getOutput()).not.toMatch(/#start|^ERROR/m);
			// Chromium writes a page's storage in UTF-16.
			const forms = [Buffer.from(secret), Buffer.from(secret, "utf16le")];
			const leaks = listFiles(home).filter((path) => forms.some((form) => readFileSync(path).includes(form)));
			expect(leaks).toEqual([]);
		});

		it("opens the folders of its own jobs only, and only while they are folders", async () => {
			site.add("/", makePage("Home", ""));
			const app = await start();
			const id = await startCheck();
			await vi.waitFor(async () => {
				expect((await app.send(`/api/jobs/${id}`)).value.job).toMatchObject({ status: "finished" });
			}, WAIT);

			const program = process.execPath;
			expect((await app.send(`/api/jobs/${id}/open-folder`, { folder: program })).status).toBe(400);
			expect((await app.send("/api/jobs/0123456789abcdef/open-folder", {})).status).toBe(404);
			expect((await app.send(`/api/jobs/${encodeURIComponent(program)}/open-folder`, {})).status).toBe(404);

			// A program that has taken the folder's place isn't started.
			const [name] = readdirSync(join(home, OUTPUT_NAME)).filter((entry) => entry.startsWith("check-"));
			const folder = join(home, OUTPUT_NAME, name);
			rmSync(folder, { recursive: true });
			writeFileSync(folder, "a file");
			const { status, value } = await app.send(`/api/jobs/${id}/open-folder`, {});
			expect(status).toBe(400);
			expect(value.error).toMatchObject({ code: "bad-folder" });
		});

		it("lets the user pick a folder in a window of the computer's own", async () => {
			const app = await start();
			const picked = join(home, "picked");
			mkdirSync(picked);
			const answerPicker = (filePaths: string[]): Promise<void> =>
				app.getApp().evaluate(({ dialog }, paths) => {
					const showOpenDialog = (): unknown => Promise.resolve({ canceled: !paths.length, filePaths: paths });
					Object.assign(dialog, { showOpenDialog });
				}, filePaths);
			await answerPicker([picked]);
			const { value } = await app.send("/api/places/pick", {});
			expect((value.place as { path: string }).path).toMatch(/picked$/);
			await answerPicker([]);
			expect((await app.send("/api/places/pick", {})).value).toEqual({ place: null });

			// The form offers it, and changes where the files go only once there is a folder.
			const page = app.getPage();
			await page.getByText("More settings").click();
			await page.getByLabel("Another folder").click();
			await vi.waitFor(async () => expect(await page.getByLabel("A new folder").isChecked()).toBe(true), WAIT);
			await answerPicker([picked]);
			await page.getByLabel("Another folder").click();
			await vi.waitFor(async () => expect(await page.getByLabel("Another folder").isChecked()).toBe(true), WAIT);
		});

		it("goes nowhere else: links open in the user's browser, and other addresses not at all", async () => {
			const app = await start();
			const page = app.getPage();
			const address = page.url();
			const outside = site.getUrl("/outside");
			await page.evaluate((url) => {
				window.open(url);
				window.open(url.replace("//", "//name:password@"));
				window.open("mailto:someone@example.com");
				for (const refused of [
					"file:///etc/hosts",
					"ms-settings:",
					"javascript:alert(1)",
					"about:blank",
					"/",
					"/app.js",
				]) {
					window.open(refused);
				}
			}, outside);
			const expected = [outside, outside, "mailto:someone@example.com"];
			await vi.waitFor(async () => expect((await app.getSeen()).opened).toEqual(expected), WAIT);

			for (const target of [outside, "/app.js", "/?page", "file:///etc/hosts", "data:text/html,hello"]) {
				await page.evaluate((url) => location.assign(url), target).catch(() => undefined);
			}
			await vi.waitFor(async () => expect((await app.getSeen()).opened).toEqual([...expected, outside]), WAIT);
			expect(page.url()).toBe(address);
			expect(app.getApp().windows()).toHaveLength(1);
			expect(site.getRequests("/outside")).toEqual([]);
			// The page is still the one that is connected.
			expect((await app.send("/api/jobs")).status).toBe(200);
		});

		it("refuses the camera, the location, notifications and the like", async () => {
			const page = (await start()).getPage();
			const answers = await page.evaluate(async () => {
				const names = ["geolocation", "notifications", "camera", "microphone", "clipboard-read", "midi"];
				const states = names.map(async (name) => {
					return `${name} ${(await navigator.permissions.query({ name: name as PermissionName })).state}`;
				});
				const location = new Promise<string>((resolve) => {
					navigator.geolocation.getCurrentPosition(
						() => resolve("location given"),
						({ code }) => resolve(`location error ${code}`),
					);
				});
				const camera = navigator.mediaDevices?.getUserMedia({ video: true }).then(
					() => "camera given",
					(err: Error) => `camera ${err.name}`,
				);
				return Promise.all([...states, Notification.requestPermission(), location, camera]);
			});
			expect(answers).toEqual([
				"geolocation denied",
				"notifications denied",
				"camera denied",
				"microphone denied",
				"clipboard-read denied",
				"midi denied",
				"denied",
				// 1 is "permission denied".
				"location error 1",
				"camera NotAllowedError",
			]);
		});

		it("comes to the front when it is started a second time, and stays the only one", async () => {
			const app = await start();
			const window = await app.getApp().browserWindow(app.getPage());
			await window.evaluate((win) => {
				const focus = win.focus.bind(win);
				Object.assign(win, { focusCount: 0 });
				win.focus = () => {
					(win as unknown as { focusCount: number }).focusCount++;
					focus();
				};
				win.minimize();
			});
			const isMinimized = (): Promise<boolean> => window.evaluate((win) => win.isMinimized());
			// The virtual screen on Linux has no window manager, which is what minimizes a window there.
			if (process.platform !== "linux") await vi.waitFor(async () => expect(await isMinimized()).toBe(true), WAIT);

			const { exitCode, stderr } = await runElectron();
			expect(exitCode).toBe(0);
			expect(stderr).toContain("The app is open already.");
			await vi.waitFor(async () => {
				expect(await window.evaluate((win) => (win as unknown as { focusCount: number }).focusCount)).toBe(1);
			}, WAIT);
			expect(await isMinimized()).toBe(false);
			expect(app.getApp().windows()).toHaveLength(1);
		});

		it("remembers its size and place, on a screen that is there", async () => {
			const setBounds = async (x: number, y: number): Promise<void> => {
				const window = await desktop!.getApp().browserWindow(desktop!.getPage());
				await window.evaluate((win, place) => win.setBounds({ ...place, width: 700, height: 500 }), { x, y });
				// Electron writes them down a moment after the last change.
				await new Promise((resolve) => setTimeout(resolve, 1000));
				await desktop!.closeWindow();
				await desktop!.waitForEnd();
			};
			const getBounds = async (): Promise<{ x: number; y: number; width: number; height: number }> => {
				const window = await desktop!.getApp().browserWindow(desktop!.getPage());
				return window.evaluate((win) => win.getBounds());
			};
			await start();
			await setBounds(60, 70);
			await start();
			expect(await getBounds()).toEqual({ x: 60, y: 70, width: 700, height: 500 });

			await setBounds(-9000, -9000);
			const app = await start();
			const { x, y, width } = await getBounds();
			const area = await app.getApp().evaluate(({ screen }) => screen.getPrimaryDisplay().workArea);
			// Enough of it to take hold of.
			expect(x + width).toBeGreaterThanOrEqual(area.x + 50);
			expect(y).toBeGreaterThanOrEqual(area.y);
		});

		it("asks before it closes while a job runs, then ends the job properly", async () => {
			const app = await start();
			await startLongCheck();
			await app.closeWindow();
			await vi.waitFor(async () => expect((await app.getSeen()).messages).toEqual([END_QUESTION]), WAIT);
			expect((await app.send("/api/jobs")).value.jobs).toMatchObject([{ status: "running" }]);

			// The menu's way, which doesn't begin with the window.
			await app.getApp().evaluate(({ app: program }) => program.quit());
			await vi.waitFor(async () => expect((await app.getSeen()).messages).toEqual([END_QUESTION, END_QUESTION]), WAIT);
			expect((await app.send("/api/jobs")).value.jobs).toMatchObject([{ status: "running" }]);

			await app.setAnswer(0);
			await app.closeWindow();
			expect(await app.waitForEnd()).toBe(0);
			expect(readReport().summary).toMatchObject({ stopReason: "cancelled", ok: 1 });
			await vi.waitFor(async () => expect(await findProcesses(home)).toEqual([]), WAIT);
		});

		// Windows has no such signal: there, it would end the program at once.
		it.skipIf(process.platform === "win32")("ends its jobs without asking when the system ends it", async () => {
			const app = await start();
			await startLongCheck();
			app.getProcess().kill("SIGTERM");
			expect(await app.waitForEnd()).toBe(0);
			expect(readReport().summary).toMatchObject({ stopReason: "cancelled", ok: 1 });
		});

		it("says why it can't start, and ends with 3", async () => {
			writeFileSync(join(home, OUTPUT_NAME), "a file where the folder should be");
			const { exitCode, stderr } = await runElectron(["-r", writeStub()]);
			expect(exitCode).toBe(3);
			expect(stderr).toMatch(/BOX WebSpider Link Sleuth: The app can't start\.\s+Can't make the folder/);
		});

		it("says why its page can't be shown, without the start code, and ends with 3", async () => {
			// Nothing listens there. Electron's error has the address that couldn't be loaded.
			const stub = writeStub(`
				const { BrowserWindow } = require("electron");
				const { loadURL } = BrowserWindow.prototype;
				BrowserWindow.prototype.loadURL = function (address) {
					return loadURL.call(this, address.replace(/:\\d+/, ":9"));
				};
			`);
			const { exitCode, stderr } = await runElectron(["-r", stub]);
			expect(exitCode).toBe(3);
			expect(stderr).toMatch(/BOX WebSpider Link Sleuth: The app can't start\.\s+The app's page can't be shown: ERR_/);
			expect(stderr).not.toMatch(/start=[\w-]/);
			await vi.waitFor(async () => expect(await findProcesses(home)).toEqual([]), WAIT);
		});

		it(
			"ends with Ctrl+C in the terminal that npm run gui was started in",
			async () => {
				const loader = pathToFileURL(join(PROJECT_ROOT, "node_modules/tsx/dist/loader.mjs")).href;
				const args = [loader, join(PROJECT_ROOT, "scripts/gui.ts"), getSettingsArg(home)];
				const program = startInTerminal(args, home, getHomeEnv(home), "--import");
				// The server makes it, so the app has begun. A busy computer takes long for a terminal, the launcher and Electron.
				const hasBegun = await vi
					.waitFor(() => expect(existsSync(join(home, OUTPUT_NAME))).toBe(true), { ...WAIT, timeout: TERMINAL_MS })
					.then(
						() => true,
						() => false,
					);
				program.pressCtrlC();
				const { exitCode, stderr } = await program.result;
				expect(hasBegun, stderr).toBe(true);
				expect(stderr).toContain("Ending the app.");
				expect(exitCode).toBe(0);
				await vi.waitFor(async () => expect(await findProcesses(home)).toEqual([]), WAIT);
			},
			TERMINAL_TEST_MS,
		);
	},
);

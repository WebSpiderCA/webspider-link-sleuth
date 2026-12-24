import type { ChildProcess } from "node:child_process";
import type { ElectronApplication, Page } from "playwright-core";

import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { vi } from "vitest";

import { _electron } from "playwright-core";

import { PROJECT_ROOT } from "../../scripts/bundles";
import { findElectron } from "../../scripts/electronProgram";
import { waitWithTimeout } from "../../src/lib/cancel";

/** What the page keeps the session's secret under. */
export const SECRET_NAME = "webspider-secret";
export const WAIT = { timeout: 30_000, interval: 50 };

/** What the program asked its user, and showed outside its window. */
type SeenByUser = {
	/** Each message box: its message, and the text of its buttons. */
	messages: { message: string; buttons: string[] }[];
	/** Each address it opened in the user's browser. */
	opened: string[];
};

/**
 * Get why the window can't be tested on this computer.
 * @return The reason, or null when it can
 */
export function getSkipReason(): string | null {
	if (findElectron() === null) {
		return "Electron's program isn't here: \"node node_modules/electron/install.js\" downloads it";
	}
	if (process.platform === "linux" && !process.env.DISPLAY) return "there is no screen: use xvfb-run";
	return null;
}

/**
 * DesktopApp is the built app in its window, with a home folder of its own, so that nothing of the user's is touched.
 */
export class DesktopApp {
	private app: ElectronApplication;
	/** Playwright doesn't know it any more once it has ended. */
	private child: ChildProcess;
	private page: Page;
	private output: string[];

	public constructor(app: ElectronApplication, page: Page, output: string[]) {
		this.app = app;
		this.child = app.process();
		this.page = page;
		this.output = output;
	}

	/** Get what runs in Electron's main process. */
	public getApp(): ElectronApplication {
		return this.app;
	}

	/** Get the program. */
	public getProcess(): ChildProcess {
		return this.child;
	}

	/** Get the page in the window. */
	public getPage(): Page {
		return this.page;
	}

	/** Get what the program wrote. */
	public getOutput(): string {
		return this.output.join("");
	}

	/** Get what the user was asked and shown since the start. */
	public async getSeen(): Promise<SeenByUser> {
		return this.app.evaluate(() => (globalThis as unknown as { seen: SeenByUser }).seen);
	}

	/** Choose what the user answers from now on: the number of the button, or null for no answer yet. */
	public async setAnswer(answer: number | null): Promise<void> {
		await this.app.evaluate((_electron, value) => {
			(globalThis as unknown as { answer: number | null }).answer = value;
		}, answer);
	}

	/** Send a request to the app's API as its page does, and get the answer. */
	public async send(path: string, body?: unknown): Promise<{ status: number; value: Record<string, unknown> }> {
		return this.page.evaluate(
			async ([address, text, name]) => {
				const headers = {
					Authorization: `Bearer ${sessionStorage.getItem(name) ?? ""}`,
					"Content-Type": "application/json",
				};
				const reply = await fetch(address, text === "" ? { headers } : { method: "POST", headers, body: text });
				return { status: reply.status, value: (await reply.json()) as Record<string, unknown> };
			},
			[path, body === undefined ? "" : JSON.stringify(body), SECRET_NAME] as const,
		);
	}

	/** Close the window as its user does. */
	public async closeWindow(): Promise<void> {
		// It may be gone before the answer comes.
		await this.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close()).catch(() => undefined);
	}

	/**
	 * Wait until the program has ended.
	 * @return A promise that resolves to its exit code
	 */
	public async waitForEnd(): Promise<number | null> {
		const { child } = this;
		await vi.waitFor(() => {
			if (child.exitCode === null && child.signalCode === null) throw new Error("The app still runs.");
		}, WAIT);
		return child.exitCode;
	}
}

/** Get the environment of a program whose user has a home folder. */
export function getHomeEnv(home: string): Record<string, string> {
	// Chrome on Windows doesn't start for a user without it.
	mkdirSync(join(home, "AppData/Local"), { recursive: true });
	const env = { ...process.env, HOME: home, USERPROFILE: home, TMPDIR: home, TEMP: home, TMP: home };
	return Object.fromEntries(Object.entries(env).filter((pair): pair is [string, string] => pair[1] !== undefined));
}

/** Get what tells Electron where to keep the app's settings. */
export function getSettingsArg(home: string): string {
	return `--user-data-dir=${join(home, "settings")}`;
}

/** Get what starts the app with settings of its own: what follows Electron's name on the command line. */
export function getElectronArgs(home: string): string[] {
	// Without a separator at the end: Playwright puts it in quotes, and a backslash before one is taken for a part of it.
	return [getSettingsArg(home), resolve(PROJECT_ROOT)];
}

/**
 * Start the built app, and wait until its page is connected. Its messages aren't shown but remembered, and nothing is opened
 * outside it.
 * @param home The user's home folder
 * @return A promise that resolves to the app, which the test must end. It rejects, with nothing left running, when the app
 * doesn't start
 */
export async function startDesktopApp(home: string): Promise<DesktopApp> {
	// Not with the program's path: Playwright then doesn't hold the app back until it listens, and now and then waits forever.
	const app = await _electron.launch({
		// A computer without a camera would refuse it for that reason alone.
		args: ["--use-fake-device-for-media-stream", ...getElectronArgs(home)],
		env: getHomeEnv(home),
		chromiumSandbox: true,
	});
	const child = app.process();
	const output: string[] = [];
	for (const stream of [child.stdout, child.stderr]) {
		stream?.setEncoding("utf8").on("data", (text: string) => output.push(text));
	}
	try {
		// Playwright waits without an end for a program that shows a message box of its own.
		const page = await waitWithTimeout(connectApp(app), WAIT.timeout, "The app's page isn't there.");
		return new DesktopApp(app, page, output);
	} catch (err) {
		child.kill("SIGKILL");
		throw new Error(`The app didn't start: ${String(err)}\n${output.join("")}`, { cause: err });
	}
}

/** Replace what would show something outside the window, and wait until the page has the session's secret. */
async function connectApp(app: ElectronApplication): Promise<Page> {
	await app.evaluate(({ dialog, shell }) => {
		const state = globalThis as unknown as { seen: SeenByUser; answer: number | null };
		state.seen = { messages: [], opened: [] };
		state.answer = 1;
		const showMessageBox = async (...args: unknown[]): Promise<{ response: number; checkboxChecked: boolean }> => {
			const { message, buttons = [] } = args.at(-1) as { message: string; buttons?: string[] };
			state.seen.messages.push({ message, buttons });
			while (state.answer === null) await new Promise((resolve) => setTimeout(resolve, 20));
			return { response: state.answer, checkboxChecked: false };
		};
		Object.assign(dialog, { showMessageBox });
		Object.assign(shell, {
			openExternal: (address: string): Promise<void> => {
				state.seen.opened.push(address);
				return Promise.resolve();
			},
		});
	});
	const page = await app.firstWindow();
	// Not with Playwright's own wait: the page's rules don't let it run.
	await vi.waitFor(async () => {
		if (!(await page.evaluate((name) => sessionStorage.getItem(name), SECRET_NAME))) throw new Error("Not connected.");
	}, WAIT);
	return page;
}

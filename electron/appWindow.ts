import type { Logger } from "../src/types/logger";
import type { BrowserWindow, BrowserWindowConstructorOptions, Dialog, NativeTheme } from "electron";

import { APP_NAME } from "../src/lib/appInfo";
import { getErrorMessage } from "../src/lib/errors";
import { getErrorCode } from "../src/lib/safeFile";

/** What the window is made with. */
type WindowParts = {
	createWindow: (options: BrowserWindowConstructorOptions) => BrowserWindow;
	dialog: Pick<Dialog, "showMessageBox" | "showOpenDialog">;
	theme: Pick<NativeTheme, "shouldUseDarkColors" | "on">;
	/** Gets a new address that opens the app connected. It is never logged or shown: it holds a code. */
	createStartAddress: () => string;
	/** The icon for the window and the taskbar. */
	iconPath: string;
	/** Says whether the app is about to end. What happens to the page doesn't matter then. */
	isEnding: () => boolean;
	/** Ends the app, as closing the window does. */
	quit: () => void;
	logger: Logger;
};

/** A question with two answers. */
type Question = { type: "question" | "error"; message: string; detail: string; yes: string; no: string };

/** The places of a question's answers among its buttons. */
const YES_BUTTON = 0;
const NO_BUTTON = 1;

/** The name that Electron keeps the window's size and place under. */
const WINDOW_NAME = "main";
/** Without "persist:", nothing of the session reaches the disk: the page keeps its secret there. */
export const SESSION_NAME = "app";

/** The size of a new window. Electron makes it smaller when the screen is. */
const START_SIZE = { width: 1200, height: 850 };
/** The page fits a phone. Smaller than this, its menus don't. */
const MIN_SIZE = { minWidth: 400, minHeight: 400 };

/** The page's own background, `--ground` in its palette, so that a new window doesn't flash. */
const GROUND = { light: "#f8fafc", dark: "#0f172a" };

/**
 * AppWindow is the app's one window: it shows the app's page, and asks and tells the user what the page can't.
 */
export class AppWindow {
	private parts: WindowParts;
	private window: BrowserWindow | null;

	/**
	 * Create it. Nothing is shown until `open`.
	 * @param parts What it is made with
	 */
	public constructor(parts: WindowParts) {
		this.parts = parts;
		this.window = null;
	}

	/**
	 * Open the window, and show it once the page is there.
	 * @return A promise that resolves when it is shown. It rejects when the page can't be loaded
	 */
	public async open(): Promise<void> {
		const { createWindow, theme, iconPath } = this.parts;
		const window = createWindow({
			...START_SIZE,
			...MIN_SIZE,
			name: WINDOW_NAME,
			windowStatePersistence: true,
			title: APP_NAME,
			icon: iconPath,
			backgroundColor: this.getGround(),
			autoHideMenuBar: true,
			show: false,
			webPreferences: {
				partition: SESSION_NAME,
				contextIsolation: true,
				sandbox: true,
				webSecurity: true,
				nodeIntegration: false,
				webviewTag: false,
				devTools: false,
				// It would download word lists from the internet.
				spellcheck: false,
			},
		});
		this.window = window;
		theme.on("updated", () => {
			if (!window.isDestroyed()) window.setBackgroundColor(this.getGround());
		});
		window.webContents.on("render-process-gone", (_event, { reason }) => {
			// It never rejects.
			if (reason !== "clean-exit") void this.handleCrash(reason);
		});
		await this.load(window);
		window.show();
	}

	/** Bring the window to the front, when there is one. */
	public bringToFront(): void {
		const { window } = this;
		// It can be gone already while the app ends.
		if (!window || window.isDestroyed()) return;
		const isMinimized = window.isMinimized();
		// Before the page is loaded, it is about to appear by itself.
		if (!isMinimized && !window.isVisible()) return;
		if (isMinimized) window.restore();
		window.show();
		window.focus();
	}

	/**
	 * Let the user pick a folder.
	 * @return A promise that resolves to its path, or null when they closed the picker
	 */
	public async pickFolder(): Promise<string | null> {
		const { canceled, filePaths } = await this.parts.dialog.showOpenDialog(this.getWindow(), {
			title: "Choose a folder for the results",
			buttonLabel: "Choose this folder",
			properties: ["openDirectory", "createDirectory"],
		});
		return canceled ? null : (filePaths[0] ?? null);
	}

	/**
	 * Ask whether to end the app while jobs run.
	 * @param jobCount How many run or wait
	 * @return A promise that resolves to true when the user wants to end it
	 */
	public async askToEnd(jobCount: number): Promise<boolean> {
		return this.ask({
			type: "question",
			message:
				jobCount === 1
					? "A check or copy is still running."
					: `${jobCount} checks or copies are still running or waiting.`,
			detail:
				"If you quit now, what was found so far is saved first, which can take up to a minute. " +
				"It will be in your list the next time.",
			yes: "Quit",
			no: "Keep running",
		});
	}

	/**
	 * Tell the user what went wrong.
	 * @param message What
	 * @return A promise that resolves when they have closed the message
	 */
	public async tell(message: string): Promise<void> {
		await this.parts.dialog.showMessageBox(this.getWindow(), { type: "error", title: APP_NAME, message });
	}

	/** Load the page with a new start code. */
	private async load(window: BrowserWindow): Promise<void> {
		try {
			await window.loadURL(this.parts.createStartAddress());
		} catch (err) {
			// Not the error itself, nor as a cause: its text has the whole address, with the code.
			throw new Error(`The app's page can't be shown: ${getErrorCode(err) || "unknown error"}.`);
		}
	}

	/**
	 * Offer to load the page again after it crashed. The jobs aren't in the page, so they go on.
	 * @param reason Electron's word for what happened
	 * @return A promise that resolves when the page is there again, or the app is ending. It never rejects
	 */
	private async handleCrash(reason: string): Promise<void> {
		const { logger, isEnding, quit } = this.parts;
		if (isEnding()) return;
		logger.error(`ERROR: The app's page stopped: reason=${reason}`);
		try {
			const isWanted = await this.ask({
				type: "error",
				message: "The window has stopped working.",
				detail: "Checks and copies that are running go on. Open the window again to see them.",
				yes: "Open it again",
				no: "Quit",
			});
			if (isEnding()) return;
			if (!isWanted) {
				quit();
				return;
			}
			await this.load(this.getWindow());
			// It may have crashed before it was shown at all.
			this.getWindow().show();
		} catch (err) {
			const message = getErrorMessage(err);
			logger.error(`ERROR: ${message}`);
			if (isEnding()) return;
			await this.tell(message).catch(() => undefined);
			quit();
		}
	}

	/** Ask a question. Esc chooses the second answer, and so does Enter, unless it is about a failure. */
	private async ask({ type, message, detail, yes, no }: Question): Promise<boolean> {
		const { response } = await this.parts.dialog.showMessageBox(this.getWindow(), {
			type,
			title: APP_NAME,
			message,
			detail,
			buttons: [yes, no],
			defaultId: type === "question" ? NO_BUTTON : YES_BUTTON,
			cancelId: NO_BUTTON,
			// Windows would make large links of them.
			noLink: true,
		});
		return response === YES_BUTTON;
	}

	/** Get the background for the system's light or dark colours. */
	private getGround(): string {
		return this.parts.theme.shouldUseDarkColors ? GROUND.dark : GROUND.light;
	}

	/** Get the window. Defensive: nothing asks for it before `open`. */
	private getWindow(): BrowserWindow {
		if (!this.window) throw new Error("The window isn't open.");
		return this.window;
	}
}

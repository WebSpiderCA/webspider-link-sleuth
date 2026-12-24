import type { BrowserWindow, BrowserWindowConstructorOptions, MessageBoxOptions } from "electron";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { AppWindow, SESSION_NAME } from "./appWindow";

const logger = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
const START_ADDRESS = "http://127.0.0.1:50123/#start=secret-code";
/** What Electron's own error has: the address with the code. */
const LOAD_ERROR = Object.assign(new Error(`ERR_CONNECTION_REFUSED (-102) loading '${START_ADDRESS}'`), {
	code: "ERR_CONNECTION_REFUSED",
});

/** The parts of Electron's window that are used. */
const browserWindow = {
	loadURL: vi.fn(),
	show: vi.fn(),
	focus: vi.fn(),
	restore: vi.fn(),
	isMinimized: vi.fn(),
	isVisible: vi.fn(),
	isDestroyed: vi.fn(),
	setBackgroundColor: vi.fn(),
	webContents: { on: vi.fn() },
};
const theme = { shouldUseDarkColors: false, on: vi.fn() };
const dialog = { showMessageBox: vi.fn(), showOpenDialog: vi.fn() };
const quit = vi.fn();
let options: BrowserWindowConstructorOptions;
let isEnding: boolean;
let appWindow: AppWindow;

beforeEach(() => {
	vi.resetAllMocks();
	browserWindow.loadURL.mockResolvedValue(undefined);
	browserWindow.isVisible.mockReturnValue(true);
	theme.shouldUseDarkColors = false;
	isEnding = false;
	appWindow = new AppWindow({
		createWindow: (given) => {
			options = given;
			return browserWindow as unknown as BrowserWindow;
		},
		dialog,
		theme: theme as unknown as ConstructorParameters<typeof AppWindow>[0]["theme"],
		createStartAddress: () => START_ADDRESS,
		iconPath: "/icon.png",
		isEnding: () => isEnding,
		quit,
		logger,
	});
});

/** Let the page crash. */
function crash(reason: string): void {
	const [, listener] = browserWindow.webContents.on.mock.calls.find(([name]) => name === "render-process-gone")!;
	(listener as (event: unknown, details: { reason: string }) => void)({}, { reason });
}

/** Get what the last message box said. */
function getMessage(): MessageBoxOptions {
	return dialog.showMessageBox.mock.calls.at(-1)?.[1] as MessageBoxOptions;
}

describe("AppWindow", () => {
	it("shows the window only when the page is there", async () => {
		let finish = (): void => undefined;
		browserWindow.loadURL.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
		const isOpen = appWindow.open();
		expect(browserWindow.loadURL.mock.calls).toEqual([[START_ADDRESS]]);
		expect(options.show).toBe(false);
		expect(browserWindow.show).not.toHaveBeenCalled();
		finish();
		await isOpen;
		expect(browserWindow.show).toHaveBeenCalledOnce();
	});

	it("gives the page nothing of the computer, and keeps nothing of it on the disk", async () => {
		await appWindow.open();
		expect(options.webPreferences).toEqual({
			partition: SESSION_NAME,
			contextIsolation: true,
			sandbox: true,
			webSecurity: true,
			nodeIntegration: false,
			webviewTag: false,
			devTools: false,
			spellcheck: false,
		});
		expect(SESSION_NAME.startsWith("persist:")).toBe(false);
	});

	it("says why the page can't be shown, without the start code", async () => {
		browserWindow.loadURL.mockRejectedValue(LOAD_ERROR);
		const err = (await appWindow.open().catch((thrown: unknown) => thrown)) as Error;
		expect(err.message).toBe("The app's page can't be shown: ERR_CONNECTION_REFUSED.");
		expect(err.cause).toBeUndefined();
		expect(browserWindow.show).not.toHaveBeenCalled();
	});

	it("follows the system's light and dark colours", async () => {
		theme.shouldUseDarkColors = true;
		await appWindow.open();
		expect(options.backgroundColor).toBe("#0f172a");
		theme.shouldUseDarkColors = false;
		const [name, update] = theme.on.mock.calls[0] as [string, () => void];
		update();
		expect([name, browserWindow.setBackgroundColor.mock.calls]).toEqual(["updated", [["#f8fafc"]]]);
		// The colours can change while the app ends.
		browserWindow.isDestroyed.mockReturnValue(true);
		update();
		expect(browserWindow.setBackgroundColor).toHaveBeenCalledOnce();
	});

	it("comes to the front, also when it was minimized, but not before the page is there", async () => {
		appWindow.bringToFront();
		const isOpen = appWindow.open();
		browserWindow.isVisible.mockReturnValue(false);
		appWindow.bringToFront();
		expect(browserWindow.focus).not.toHaveBeenCalled();
		await isOpen;
		browserWindow.isMinimized.mockReturnValue(true);
		appWindow.bringToFront();
		expect(browserWindow.restore).toHaveBeenCalledOnce();
		expect(browserWindow.focus).toHaveBeenCalledOnce();
	});

	it("doesn't touch a window that is gone when the app is started again while it ends", async () => {
		await appWindow.open();
		browserWindow.isDestroyed.mockReturnValue(true);
		// What Electron does with every other call.
		browserWindow.isMinimized.mockImplementation(() => {
			throw new TypeError("Object has been destroyed");
		});
		appWindow.bringToFront();
		expect(browserWindow.show).toHaveBeenCalledOnce();
		expect(browserWindow.focus).not.toHaveBeenCalled();
	});

	it("gives the folder that the user picks, or null", async () => {
		await appWindow.open();
		dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ["/picked"] });
		expect(await appWindow.pickFolder()).toBe("/picked");
		dialog.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
		expect(await appWindow.pickFolder()).toBeNull();
		expect(dialog.showOpenDialog.mock.calls[0][0]).toBe(browserWindow);
	});

	it("asks before jobs are stopped, and Enter and Esc keep them", async () => {
		await appWindow.open();
		dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
		expect(await appWindow.askToEnd(1)).toBe(true);
		expect(getMessage()).toMatchObject({
			message: "A check or copy is still running.",
			buttons: ["Quit", "Keep running"],
			defaultId: 1,
			cancelId: 1,
		});
		dialog.showMessageBox.mockResolvedValueOnce({ response: 1 });
		expect(await appWindow.askToEnd(3)).toBe(false);
		expect(getMessage().message).toBe("3 checks or copies are still running or waiting.");
	});

	it("offers to open the page again after it crashed", async () => {
		await appWindow.open();
		dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
		crash("oom");
		await vi.waitFor(() => expect(browserWindow.show).toHaveBeenCalledTimes(2));
		expect(browserWindow.loadURL).toHaveBeenCalledTimes(2);
		expect(getMessage()).toMatchObject({ message: "The window has stopped working.", defaultId: 0 });
		expect(quit).not.toHaveBeenCalled();
	});

	it("ends the app when the user doesn't want a crashed page back, or it can't be loaded", async () => {
		await appWindow.open();
		dialog.showMessageBox.mockResolvedValueOnce({ response: 1 });
		crash("crashed");
		await vi.waitFor(() => expect(quit).toHaveBeenCalledOnce());

		dialog.showMessageBox.mockResolvedValue({ response: 0 });
		browserWindow.loadURL.mockRejectedValue(LOAD_ERROR);
		crash("crashed");
		await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(2));
		expect(getMessage().message).toBe("The app's page can't be shown: ERR_CONNECTION_REFUSED.");
		expect(JSON.stringify(logger.error.mock.calls)).not.toContain("secret-code");
	});

	it("doesn't ask about a page that ended with the app", async () => {
		await appWindow.open();
		crash("clean-exit");
		isEnding = true;
		crash("killed");
		expect(dialog.showMessageBox).not.toHaveBeenCalled();
	});
});

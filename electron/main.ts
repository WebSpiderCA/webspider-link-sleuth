import type { Logger } from "../src/types/logger";
import type { WebContents } from "electron";

import { app, BrowserWindow, dialog, Menu, nativeTheme, session as sessions, shell } from "electron";

import { join } from "node:path";

import { APP_NAME, VERSION } from "../src/lib/appInfo";
import { startAppServer } from "../src/lib/appServer";
import { CancelSignals } from "../src/lib/cancelSignals";
import { getErrorDetails } from "../src/lib/errorDetails";
import { getErrorMessage } from "../src/lib/errors";
import { EXIT_CODES } from "../src/lib/exitCodes";
import { createLogger, ignoreLostOutput } from "../src/lib/logger";
import { openFolder } from "../src/lib/systemOpener";
import { AppEnding } from "./appEnding";
import { AppWindow, SESSION_NAME } from "./appWindow";
import { logWarnings } from "./programWarnings";
import { guardContents, guardSession } from "./windowGuard";
import { getClickMenu, getMenuTemplate } from "./windowMenu";

/** What Windows groups the app's windows in the taskbar by. */
const APP_ID = "com.webspider.linksleuth";
/** The app's page with its pictures, beside the built program (`scripts/bundles.ts`). */
const PAGE_DIR = join(import.meta.dirname, "app");
/** Windows picks the right size from the one file. The other systems make theirs from a large picture. */
const LARGE_ICON = join(PAGE_DIR, "assets/icon-512.png");
const WINDOW_ICON = process.platform === "win32" ? join(PAGE_DIR, "assets/icon.ico") : LARGE_ICON;

/** Electron crashed in 5 of 600 tries on Windows when it had to end in the moment it had started, and in none after this. */
const EXIT_DELAY_MS = 300;

const consoleLogger = createLogger({ verbose: false, quiet: false });
/** The window shows how the jobs go. */
const logger: Logger = { ...consoleLogger, info: consoleLogger.debug };

let hasFailed = false;

/**
 * Tell the user about a failure that the app can't go on after, and end it.
 * @param message What went wrong, for the user
 */
function failApp(message: string): void {
	// The message box lets other work go on, which may fail too.
	if (hasFailed) return;
	hasFailed = true;
	dialog.showErrorBox(APP_NAME, message);
	// Not "quit": that asks, and waits. The browsers of jobs end with the program.
	setTimeout(() => app.exit(EXIT_CODES.failed), EXIT_DELAY_MS);
}

/** Handle an error that nothing else did. What still runs can't be trusted. */
function handleFatalError(err: unknown): void {
	for (const line of getErrorDetails(err)) logger.error(line);
	failApp(`Something went wrong that shouldn't, and the app has to end:\n\n${getErrorMessage(err)}`);
}

/**
 * Show the menu for the right mouse button on a page.
 * @param contents What shows the page
 */
function addClickMenu(contents: WebContents): void {
	contents.on("context-menu", (_event, params) => {
		const items = getClickMenu(params);
		if (items.length) Menu.buildFromTemplate(items).popup();
	});
}

/**
 * Start the server and open the window. The app then runs until the user ends it.
 * @param endSignal Ends it without the user
 * @return A promise that resolves when the window is shown. It rejects when the app can't be started
 */
async function startApp(endSignal: AbortSignal): Promise<void> {
	Menu.setApplicationMenu(Menu.buildFromTemplate(getMenuTemplate(process.platform)));
	app.setAboutPanelOptions({ applicationName: APP_NAME, applicationVersion: VERSION, iconPath: LARGE_ICON });
	app.dock?.setIcon(LARGE_ICON);
	guardSession(sessions.fromPartition(SESSION_NAME));

	const server = await startAppServer({
		logger,
		pageDir: PAGE_DIR,
		pickFolder: () => window.pickFolder(),
		// Not Electron's own way, which starts a folder with a program's name on macOS.
		openFolder,
	});
	const ending: AppEnding = new AppEnding({
		countActiveJobs: server.countActiveJobs,
		askUser: (jobCount) => window.askToEnd(jobCount),
		stop: server.stop,
		tellUser: (message) => window.tell(message),
		quit: () => app.quit(),
		logger,
	});
	const window: AppWindow = new AppWindow({
		createWindow: (options) => new BrowserWindow(options),
		dialog,
		theme: nativeTheme,
		createStartAddress: server.createStartAddress,
		iconPath: WINDOW_ICON,
		isEnding: () => ending.isEnding(),
		quit: () => app.quit(),
		logger,
	});

	const openOutside = (address: string): void => {
		shell.openExternal(address).catch((err: unknown) => {
			logger.warn(`WARN: The link can't be opened: ${getErrorMessage(err)}`);
			// The window may be gone already. A message that can't be shown is no reason to end the app.
			void window.tell("This computer can't open the link in a browser or mail program.").catch(() => undefined);
		});
	};
	app.on("web-contents-created", (_event, contents) => {
		guardContents(contents, { appAddress: server.address, openOutside });
		addClickMenu(contents);
	});
	app.on("browser-window-created", (_event, created) => {
		created.on("close", (event) => ending.handleRequest(event));
	});
	app.on("before-quit", (event) => ending.handleRequest(event));
	app.on("second-instance", () => window.bringToFront());

	try {
		await window.open();
	} catch (err) {
		// The user may have ended the app before the page was there.
		if (ending.isEnding()) return;
		await server.stop().catch((stopErr: unknown) => logger.error(`ERROR: ${getErrorMessage(stopErr)}`));
		throw err;
	}
	// Nobody is asked: there may be nobody at the window.
	if (endSignal.aborted) void ending.end();
	else endSignal.addEventListener("abort", () => void ending.end());
}

/**
 * Let whatever started the app end it: `npm run gui` (`scripts/gui.ts`), over Node's message channel.
 * @param endRequest Gets aborted then. That can come before there is anything to end
 */
function listenToStarter(endRequest: AbortController): void {
	// Only there when a Node program started this one. Losing it means that the terminal was closed.
	process.on("message", () => endRequest.abort());
	process.on("disconnect", () => endRequest.abort());
}

/**
 * Let the system end the app, such as when the user signs out on Linux. Electron has to be ready: it sets handlers of its
 * own while it starts, which would ask the user.
 * @param endRequest Gets aborted then
 */
function listenToSystem(endRequest: AbortController): void {
	const signals = new CancelSignals({
		onCancel: () => endRequest.abort(),
		onStopNow: () => app.exit(EXIT_CODES.cancelled),
	});
	signals.listen();
}

process.on("uncaughtException", handleFatalError);
ignoreLostOutput();
logWarnings(process, logger);
const endRequest = new AbortController();
listenToStarter(endRequest);
app.enableSandbox();
if (process.platform === "win32") app.setAppUserModelId(APP_ID);
if (app.requestSingleInstanceLock()) {
	// Not with "await" here: Electron isn't ready before this file has run to its end.
	app
		.whenReady()
		.then(() => {
			listenToSystem(endRequest);
			return startApp(endRequest.signal);
		})
		.catch((err: unknown) => {
			const message = getErrorMessage(err);
			logger.error(`ERROR: ${message}`);
			failApp(`The app can't start.\n\n${message}`);
		});
} else {
	console.error("The app is open already. Its window comes to the front.");
	app.quit();
}

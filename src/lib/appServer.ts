import type { Logger } from "../types/logger";
import type { PageFiles } from "./appPage";
import type { RunJob } from "./jobRunner";
import type { LocalServer } from "./localServer";
import type { IncomingMessage, ServerResponse } from "node:http";

import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { AppApi } from "./appApi";
import { loadPageFiles, sendPageFile } from "./appPage";
import { AppSession } from "./appSession";
import { ContentServer } from "./contentServer";
import { getErrorMessage } from "./errors";
import { EventHub } from "./eventHub";
import { AppError, sendError } from "./httpReplies";
import { JobManager } from "./jobManager";
import { runJob } from "./jobRunner";
import { JobStore } from "./jobStore";
import { getLocalAddress, startLocalServer } from "./localServer";
import { OutputPlaces } from "./outputPlaces";
import { checkSource, parseTarget } from "./requestGuard";
import { StartPage } from "./startPage";
import { openFolder } from "./systemOpener";

/** The folder in the user's home folder that jobs write in, unless the user chose another. */
const DEFAULT_OUTPUT_NAME = "WebSpiderOut";
const API_PREFIX = "/api/";

/** How to start the app's server. */
export type AppServerOptions = {
	/** Gets what the person who started it should know. No addresses of checked sites, and no secrets. */
	logger: Logger;
	/** The folder the page was built in: `bin/app`. */
	pageDir: string;
	/** The port, or 0 for a free one. */
	port?: number;
	/** The folder that jobs write in, and that has the app's own data. */
	outputDir?: string;
	/** Lets the user pick a folder in a window of the computer's own. It gives null when they closed it. */
	pickFolder?: () => Promise<string | null>;
	/** Shows a job's folder. The computer's own file manager, unless the desktop app has another way. */
	openFolder?: (folder: string) => Promise<void>;
	/** Does the jobs' work. Tests replace it. */
	runJob?: RunJob;
};

/** A running app. */
export type RunningApp = {
	/** Such as "http://127.0.0.1:50123". Open what `createStartAddress` gives instead: this alone isn't connected. */
	address: string;
	/** Get an address that opens the app connected, once. Never log it. */
	createStartAddress: () => string;
	/**
	 * Open the app in the user's own browser, connected.
	 * @return A promise that resolves when the browser is starting. It rejects when none can be started
	 */
	openInBrowser: () => Promise<void>;
	/** Count the jobs that run or wait, which `stop` would cancel. */
	countActiveJobs: () => number;
	/**
	 * End everything: jobs are cancelled and write what they found, their browsers end, and the ports are free again. Calling
	 * it again gives the same promise.
	 * @return A promise that resolves when that is done. It rejects when a job didn't stop in time
	 */
	stop: () => Promise<void>;
};

/** What answers the requests to the app's own address. */
type AppParts = { api: AppApi; pageFiles: PageFiles; logger: Logger; isClosing: () => boolean };

/**
 * Start the app's server.
 * @param options How
 * @return A promise that resolves when it can be used. It rejects, with nothing left running, when it can't be started
 */
export async function startAppServer(options: AppServerOptions): Promise<RunningApp> {
	const { logger, pageDir, port = 0, pickFolder } = options;
	const places = new OutputPlaces(resolve(options.outputDir ?? join(homedir(), DEFAULT_OUTPUT_NAME)));
	places.open();
	const pageFiles = await loadPageFiles(pageDir);

	const session = new AppSession();
	const hub = new EventHub();
	const sites = new ContentServer(logger);
	const store = new JobStore(places.getJobsDir(), logger);
	const jobs = new JobManager({ hub, places, store, sites, runJob: options.runJob ?? runJob, logger });
	const api = new AppApi({ session, hub, jobs, places, openFolder: options.openFolder ?? openFolder, pickFolder });

	let isClosing = false;
	let server: LocalServer;
	try {
		await sites.start();
		await jobs.load();
		const parts: AppParts = { api, pageFiles, logger, isClosing: () => isClosing };
		server = await startLocalServer((request, response) => void handleRequest(request, response, parts), port);
	} catch (err) {
		hub.close();
		await sites.close();
		throw err;
	}

	const address = getLocalAddress(server.port).origin;
	const createStartAddress = (): string => `${address}/#start=${session.createCode()}`;
	// Two apps that write in the same folder have different ports.
	const startPage = new StartPage(places.getDataDir(), `start-${server.port}`);
	const stop = async (): Promise<void> => {
		isClosing = true;
		try {
			await jobs.close();
		} finally {
			// After the jobs, so that the page sees how they ended.
			hub.close();
			await Promise.all([server.close(), sites.close(), startPage.remove()]);
		}
	};
	let stopping: Promise<void> | null = null;
	return {
		address,
		createStartAddress,
		openInBrowser: () => startPage.show(createStartAddress()),
		countActiveJobs: () => jobs.countActive(),
		stop: () => (stopping ??= stop()),
	};
}

/**
 * Answer a request to the app's own address.
 * @param request The request
 * @param response The answer
 * @param parts What answers it
 * @return A promise that resolves when it is answered. It never rejects
 */
async function handleRequest(
	request: IncomingMessage,
	response: ServerResponse,
	{ api, pageFiles, logger, isClosing }: AppParts,
): Promise<void> {
	try {
		const target = parseTarget(request);
		checkSource(request, getLocalAddress(request.socket.localPort ?? 0).host, target.path === "/");
		if (isClosing()) throw new AppError("closing", "The app is closing.");
		if (target.path.startsWith(API_PREFIX)) await api.handle(request, response, target);
		else sendPageFile(request, response, target.path, pageFiles);
	} catch (err) {
		if (err instanceof AppError) logger.debug(`Refused: method=${request.method} code=${err.getCode()}`);
		else logger.error(`ERROR: The app couldn't answer: ${getErrorMessage(err)}`);
		sendError(response, err);
	}
}

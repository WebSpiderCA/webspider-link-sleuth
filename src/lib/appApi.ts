import type { AppInfo, JobList, JobReply, NumberSetting, PickReply, SessionReply } from "../types/app";
import type { AppSession } from "./appSession";
import type { EventHub } from "./eventHub";
import type { JobManager } from "./jobManager";
import type { OutputPlaces } from "./outputPlaces";
import type { RequestTarget } from "./requestGuard";
import type { IncomingMessage, ServerResponse } from "node:http";

import { APP_NAME, VERSION } from "./appInfo";
import { AUTO_BROWSER, listBrowserChoices } from "./browserChoice";
import { AppError, checkFields, readJsonBody, sendJson } from "./httpReplies";
import { MAX_QUEUED_JOBS, MAX_RUNNING_JOBS } from "./jobManager";
import { getCheckSettings, getMirrorSettings, MAX_START_URLS, parseJobRequest } from "./jobRequest";
import { MAX_LIST_ITEMS } from "./jobResults";
import { CHECK_DEFAULTS, MIRROR_DEFAULTS, NUMBER_LIMITS } from "./optionLimits";
import { checkCommand, getBearer } from "./requestGuard";

/** What the API works with. */
type ApiParts = {
	session: AppSession;
	hub: EventHub;
	jobs: JobManager;
	places: OutputPlaces;
	/** Shows a folder in the computer's file manager. */
	openFolder: (folder: string) => Promise<void>;
	/** Lets the user pick a folder, in a window of the computer's own. Null when they closed it. */
	pickFolder: (() => Promise<string | null>) | undefined;
};

/** A request that has passed every check. */
type ApiCall = {
	response: ServerResponse;
	query: URLSearchParams;
	/** The job in the path, or "". */
	id: string;
	/** A command's JSON. Empty for a read. */
	body: Record<string, unknown>;
};
type Route = {
	method: "GET" | "POST";
	pattern: RegExp;
	/** Whether it works without the secret. */
	isOpen?: boolean;
	handle: (call: ApiCall) => void | Promise<void>;
};

const EVENT_NUMBER_PATTERN = /^\d{1,15}$/;
/** A size has no highest value of its own. */
const SIZE_LIMIT = { min: 1, max: Number.MAX_SAFE_INTEGER };
const CREATED = 201;

/**
 * AppApi does what the app's page asks for. Every request has to show the session's secret, except the one that gets it.
 */
export class AppApi {
	private parts: ApiParts;
	private routes: Route[];
	private isPicking: boolean;

	/**
	 * Create the API.
	 * @param parts What it works with
	 */
	public constructor(parts: ApiParts) {
		this.parts = parts;
		this.isPicking = false;
		this.routes = [
			{ method: "POST", pattern: /^\/api\/session$/, isOpen: true, handle: (call) => this.giveSecret(call) },
			{ method: "GET", pattern: /^\/api\/info$/, handle: (call) => this.sendInfo(call) },
			{ method: "GET", pattern: /^\/api\/jobs$/, handle: (call) => this.sendJobs(call) },
			{ method: "POST", pattern: /^\/api\/jobs$/, handle: (call) => this.addJob(call) },
			{ method: "GET", pattern: /^\/api\/jobs\/([\da-f]+)$/, handle: (call) => this.sendJob(call) },
			{ method: "POST", pattern: /^\/api\/jobs\/([\da-f]+)\/cancel$/, handle: (call) => this.cancelJob(call) },
			{ method: "POST", pattern: /^\/api\/jobs\/([\da-f]+)\/remove$/, handle: (call) => this.removeJob(call) },
			{ method: "POST", pattern: /^\/api\/jobs\/([\da-f]+)\/open-folder$/, handle: (call) => this.openFolder(call) },
			{ method: "POST", pattern: /^\/api\/places\/pick$/, handle: (call) => this.pickFolder(call) },
			{ method: "GET", pattern: /^\/api\/events$/, handle: (call) => this.streamEvents(call) },
		];
	}

	/**
	 * Answer a request. A command's body is read only when everything else about it is right.
	 * @param request The request, which `checkSource` has let through
	 * @param response The answer
	 * @param target Where it goes
	 * @return A promise that resolves when it is answered. It rejects when the request is refused
	 */
	public async handle(request: IncomingMessage, response: ServerResponse, target: RequestTarget): Promise<void> {
		const routes = this.routes.filter(({ pattern }) => pattern.test(target.path));
		const route = routes.find(({ method }) => method === request.method);
		// Asked first, so that nobody without the secret learns anything else.
		if (!route?.isOpen && !this.parts.session.isSecret(getBearer(request))) {
			throw new AppError("no-session", "This page isn't connected. Open the app again from where you started it.");
		}
		if (!routes.length) throw new AppError("not-found", "There is nothing at this address.");
		if (!route) throw new AppError("wrong-method", "This address can't do that.");
		let body: Record<string, unknown> = {};
		if (route.method === "POST") {
			checkCommand(request);
			body = await readJsonBody(request);
		}
		const id = route.pattern.exec(target.path)?.[1] ?? "";
		await route.handle({ response, query: target.query, id, body });
	}

	/** Give the session's secret for a start code. */
	private giveSecret({ response, body }: ApiCall): void {
		checkFields(body, ["code"]);
		const secret = typeof body.code === "string" ? this.parts.session.useCode(body.code) : null;
		if (secret === null) {
			throw new AppError(
				"bad-code",
				"This start address was used already, or is too old. Open the app again from where you started it.",
			);
		}
		const reply: SessionReply = { secret };
		sendJson(response, 200, reply);
	}

	/** Tell what the page's forms need. */
	private sendInfo({ response }: ApiCall): void {
		const appSettings = { browser: AUTO_BROWSER, keepLogins: false };
		const info: AppInfo = {
			name: APP_NAME,
			version: VERSION,
			browsers: listBrowserChoices().map(({ id, browser }) => ({ id, name: browser.name })),
			places: this.parts.places.getPlaces(),
			canPickFolder: this.parts.pickFolder !== undefined,
			defaults: {
				check: getCheckSettings(CHECK_DEFAULTS, appSettings),
				mirror: getMirrorSettings(MIRROR_DEFAULTS, appSettings),
			},
			limits: {
				numbers: getNumberLimits(),
				startUrls: MAX_START_URLS,
				runningJobs: MAX_RUNNING_JOBS,
				queuedJobs: MAX_QUEUED_JOBS,
				listItems: MAX_LIST_ITEMS,
			},
		};
		sendJson(response, 200, info);
	}

	/** List the jobs. */
	private sendJobs({ response }: ApiCall): void {
		const list: JobList = { jobs: this.parts.jobs.getViews(), seq: this.parts.hub.getSeq() };
		sendJson(response, 200, list);
	}

	/** Tell everything about a job. */
	private sendJob({ response, id }: ApiCall): void {
		sendJson(response, 200, this.parts.jobs.getDetail(id));
	}

	/** Start a job, or queue it. */
	private addJob({ response, body }: ApiCall): void {
		const plan = parseJobRequest(body, this.parts.places.getProfileDir());
		const reply: JobReply = { job: this.parts.jobs.addJob(plan) };
		sendJson(response, CREATED, reply);
	}

	/** Cancel a job. */
	private cancelJob({ response, id, body }: ApiCall): void {
		checkFields(body, []);
		const reply: JobReply = { job: this.parts.jobs.cancelJob(id) };
		sendJson(response, 200, reply);
	}

	/** Take a job off the list. */
	private removeJob({ response, id, body }: ApiCall): void {
		checkFields(body, []);
		this.parts.jobs.removeJob(id);
		sendJson(response, 200, {});
	}

	/** Show a job's folder in the file manager. */
	private async openFolder({ response, id, body }: ApiCall): Promise<void> {
		checkFields(body, []);
		await this.parts.openFolder(this.parts.jobs.getFolder(id));
		sendJson(response, 200, {});
	}

	/** Let the user pick a folder. The answer comes when they have. */
	private async pickFolder({ response, body }: ApiCall): Promise<void> {
		checkFields(body, []);
		const { pickFolder, places } = this.parts;
		if (!pickFolder) throw new AppError("not-available", "Only the desktop app can show a folder picker.");
		if (this.isPicking) throw new AppError("picker-open", "The folder picker is open already.");
		this.isPicking = true;
		// It can take the user longer than an idle connection may last.
		response.socket?.setTimeout(0);
		try {
			const path = await pickFolder();
			const reply: PickReply = { place: path === null ? null : places.addPicked(path) };
			sendJson(response, 200, reply);
		} finally {
			this.isPicking = false;
		}
	}

	/** Send events as they come. */
	private streamEvents({ response, query }: ApiCall): void {
		const after = query.get("after") ?? "";
		if (!EVENT_NUMBER_PATTERN.test(after)) {
			throw new AppError("bad-request", "The number of the last event is missing.", "after");
		}
		this.parts.hub.openStream(response, Number(after));
	}
}

/** Get the lowest and highest number of each setting that has them. */
function getNumberLimits(): AppInfo["limits"]["numbers"] {
	const limits = { ...NUMBER_LIMITS, maxFileBytes: SIZE_LIMIT, maxTotalBytes: SIZE_LIMIT };
	const pairs = Object.entries(limits).map(([name, { min, max }]) => [name, { min, max }]);
	return Object.fromEntries(pairs) as Record<NumberSetting, { min: number; max: number }>;
}

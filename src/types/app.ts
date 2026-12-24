import type { BrowserCookie } from "./browser";
import type { CrawlPhase, CrawlProgress, CrawlResult } from "./crawl";
import type { MirrorError, MirrorSkipped, MirrorSummary } from "./mirror";
import type { BrokenAnchor, CheckSummary, InvalidLink, Referrer, StopReason, UrlKind, UrlStatus } from "./report";

/*
 * What the app's page and its local server say to each other. The spec, docs/backlog/specs/S1-11-app-server.md, has the
 * addresses, the rules and examples. Only types: the page imports this file too.
 */

/** What a job does: check a site's links, or make a copy of the site. */
export type JobMode = "check" | "mirror";

/**
 * How far a job is. "stopping" is a running job that was cancelled and still writes its result. The last three are ends:
 * "finished" by itself, "cancelled" by the user, "failed" because something went wrong. The last two can have a result.
 */
export type JobStatus = "queued" | "running" | "stopping" | "finished" | "cancelled" | "failed";

/** A header to send to the site being checked. Its value can be a secret. */
export type HeaderSetting = { name: string; value: string };

/** The settings that both kinds of job have. */
type CrawlSettings = {
	/** The most clicks from a start address, or null for no limit. */
	depth: number | null;
	concurrency: number;
	delayMs: number;
	timeoutMs: number;
	waitMs: number;
	maxUrls: number;
	/** One pattern each, as `--include` and `--exclude` take them. */
	include: string[];
	exclude: string[];
	sameDomain: boolean;
	ignoreRobots: boolean;
	ignoreHttpsErrors: boolean;
	blockMedia: boolean;
	/** Show the browser's window while it works. */
	hasWindow: boolean;
	/** Use the app's own browser profile, which keeps logins from job to job. One such job runs at a time. */
	keepLogins: boolean;
	/** The id of a browser in `AppInfo.browsers`, or "auto". */
	browser: string;
	/** Such as "en-US". */
	lang: string;
};

/** The settings of a link check. */
export type CheckSettings = CrawlSettings & {
	noExternal: boolean;
	checkAnchors: boolean;
	checkMailto: boolean;
};

/** The settings of a mirror. */
export type MirrorSettings = CrawlSettings & {
	noParent: boolean;
	spanHosts: boolean;
	/** Extensions without a dot, such as "png". */
	accept: string[];
	reject: string[];
	convertLinks: boolean;
	hostFolders: boolean;
	skipExisting: boolean;
	/** In bytes. */
	maxFileBytes: number;
	maxTotalBytes: number;
};

/** The settings that can hold a secret. The server never sends their values back. */
export type SecretSettings = {
	/** Replaces the browser's whole user agent. Some sites use it as a password. */
	userAgent?: string;
	headers?: HeaderSetting[];
	cookies?: BrowserCookie[];
};

/** The settings with a lowest and a highest number. */
export type NumberSetting =
	"depth" | "concurrency" | "delayMs" | "timeoutMs" | "waitMs" | "maxUrls" | "maxFileBytes" | "maxTotalBytes";

/**
 * Where a job writes. A request never names a path: only a new folder in a place the server offers, or the folder of an
 * earlier job. Left out: a new folder with an automatic name in the place "base".
 */
export type OutputChoice =
	/** A folder in a place. Without a name, the place itself, which "base" doesn't allow. */
	| { place: string; name?: string }
	/** The folder of an earlier job of the same mode, to bring a mirror up to date or check once more. */
	| { job: string };

/** What starts a job: the body of `POST /api/jobs`. Settings that are left out have their default. */
export type JobRequest =
	| { mode: "check"; startUrls: string[]; output?: OutputChoice; settings?: Partial<CheckSettings> & SecretSettings }
	| { mode: "mirror"; startUrls: string[]; output?: OutputChoice; settings?: Partial<MirrorSettings> & SecretSettings };

/** What a reply says about the secret settings of a job: their names, never their values. */
export type SecretSettingsView = {
	hasUserAgent: boolean;
	headerNames: string[];
	cookieNames: string[];
	/** Whether a start address had a user name or password. */
	hasLogin: boolean;
};

/** A folder that jobs can write in. */
export type OutputPlace = {
	/** "base", or an id made when the user picked the folder. It is valid until the app closes. */
	id: string;
	/** Its full path, to show. */
	path: string;
};

/** A file of a check's report, besides the report itself. */
export type ResultFile = { name: string; url: string };

/**
 * Where to look at a job's result. The addresses are on another origin, which can't reach this server's commands. Open
 * them in a new tab, never in a frame. They work until the app closes.
 */
export type ResultLinks = {
	/** The HTML report, or the mirror's first page. Null when a mirror has no page to show. */
	main: string | null;
	/** The report's other files, to download. Empty for a mirror. */
	files: ResultFile[];
};

/** A job as lists show it. */
export type JobView = {
	id: string;
	mode: JobMode;
	status: JobStatus;
	/** Without user names and passwords. */
	startUrls: string[];
	settings: CheckSettings | MirrorSettings;
	secretSettings: SecretSettingsView;
	/** The full path of its folder, to show. */
	folder: string;
	/** ISO 8601 times in UTC. */
	createdAt: string;
	startedAt: string | null;
	endedAt: string | null;
	/** What it is doing. Null before it starts and after it ends. */
	phase: CrawlPhase | null;
	progress: CrawlProgress;
	/** The address that got its result last. Empty when there is none. */
	lastUrl: string;
	/** Why it failed, in one line. Null when it didn't. */
	error: string | null;
	/** Whether there is a result to look at. Cancelled and failed jobs can have one too: it is then partial. */
	hasResult: boolean;
	/** Null without a result. */
	links: ResultLinks | null;
};

/** A line of a job's log, without secrets. */
export type JobLogLine = { at: string; level: "info" | "warn" | "error"; text: string };

/** The start of a list. The rest is in the report, or in the mirror's `mirror.json`. */
export type PartialList<T> = {
	/** How many there are in all. */
	total: number;
	/** The first ones, at most `AppInfo.limits.listItems`. */
	items: T[];
};

/** One address of a check's result. */
export type ResultUrl = {
	url: string;
	status: UrlStatus;
	kind: UrlKind;
	httpStatus: number | null;
	title: string;
	/** Where redirects led, or null. */
	finalUrl: string | null;
	/** What is wrong with it, or "". For a page that couldn't be read: why. */
	problem: string;
	/** The first places it was found. */
	referrers: Referrer[];
	referrerCount: number;
};

/** What a link check found. */
export type CheckResult = {
	mode: "check";
	summary: CheckSummary;
	/** One sentence for each reason why something is missing. Empty when the check covered everything. */
	partialReasons: string[];
	durationMs: number;
	broken: PartialList<ResultUrl>;
	blocked: PartialList<ResultUrl>;
	/** Pages that opened, but whose links couldn't all be read. */
	unread: PartialList<ResultUrl>;
	redirects: PartialList<ResultUrl>;
	brokenAnchors: PartialList<BrokenAnchor>;
	/** The report has no more than the first 100 of these either. `total` counts them all. */
	invalidLinks: PartialList<InvalidLink>;
};

/** A saved page. */
export type ResultPage = { url: string; title: string; relPath: string; size: number };

/** What a mirror saved. */
export type MirrorResult = {
	mode: "mirror";
	summary: MirrorSummary;
	/** Why it ended early, or null. */
	stopReason: StopReason | null;
	stopError: string | null;
	/** Whether the folder still has the earlier, finished copy, because this mirror ended early. `links` shows that one. */
	isOldCopyKept: boolean;
	durationMs: number;
	pages: PartialList<ResultPage>;
	errors: PartialList<MirrorError>;
	skipped: PartialList<MirrorSkipped>;
	/** Whether there were more skipped addresses than `skipped.total` says: a mirror notes the first 10,000. */
	hasMoreSkipped: boolean;
};

export type JobResult = CheckResult | MirrorResult;

/** Everything about one job: the reply to `GET /api/jobs/<id>`. */
export type JobDetail = {
	job: JobView;
	/** The newest lines, oldest first. */
	log: JobLogLine[];
	/** Addresses found broken or blocked so far, while the job runs. The first ones only. Empty once it has a result. */
	problems: CrawlResult[];
	result: JobResult | null;
	/** The number of the last event that is in this reply. */
	seq: number;
};

/** The reply to `GET /api/jobs`: the newest job first. */
export type JobList = { jobs: JobView[]; seq: number };

/** The reply to `GET /api/info`. */
export type AppInfo = {
	name: string;
	version: string;
	/** The browsers found on this computer, the preferred one first. */
	browsers: { id: string; name: string }[];
	/** Where jobs can write: "base" first. */
	places: OutputPlace[];
	/** Whether `POST /api/places/pick` can show a folder picker. Only in the desktop app. */
	canPickFolder: boolean;
	defaults: { check: CheckSettings; mirror: MirrorSettings };
	limits: {
		numbers: Record<NumberSetting, { min: number; max: number }>;
		startUrls: number;
		/** The most jobs that run at once, and that wait for their turn. */
		runningJobs: number;
		queuedJobs: number;
		/** The most items in a `PartialList`. */
		listItems: number;
	};
};

/** The body of `POST /api/session`, and its reply. */
export type SessionRequest = { code: string };
export type SessionReply = { secret: string };

/** The reply to the commands about one job. */
export type JobReply = { job: JobView };

/** The reply to `POST /api/places/pick`. Null when the user closed the picker. */
export type PickReply = { place: OutputPlace | null };

/** What an event says. */
export type AppEventData =
	/** A job is new, or something in its view has changed. */
	| { type: "job"; job: JobView }
	/** An address of a running job is broken or blocked, or no longer is: then `result.status` is another one. */
	| { type: "problem"; jobId: string; result: CrawlResult }
	| { type: "log"; jobId: string; line: JobLogLine }
	/** The job isn't in the list any more. */
	| { type: "removed"; jobId: string };

/** One line of the event stream. */
export type AppEvent =
	| ({ seq: number } & AppEventData)
	/** Some events are gone: ask for `GET /api/jobs` again. The stream goes on after `seq`. */
	| { type: "reset"; seq: number }
	/** Nothing happened for a while, but the server is there. */
	| { type: "ping" }
	/** The app is closing. Don't connect again. */
	| { type: "end" };

/** Why a request was refused. */
export type AppErrorCode =
	| "bad-request"
	| "forbidden"
	| "no-session"
	| "bad-code"
	| "not-found"
	| "wrong-method"
	| "wrong-type"
	| "too-large"
	| "bad-setting"
	| "bad-folder"
	| "folder-in-use"
	| "wrong-status"
	| "too-many-jobs"
	| "too-many-streams"
	| "picker-open"
	| "not-available"
	| "closing"
	| "server-error";

/** The body of every reply that isn't a success. */
export type AppErrorReply = {
	error: {
		code: AppErrorCode;
		/** One or two sentences to show. */
		message: string;
		/** Which part of the request is wrong, such as "startUrls" or "settings.depth". */
		field?: string;
	};
};

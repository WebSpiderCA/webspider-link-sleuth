import type { AppInfo, CheckResult, JobView, MirrorResult, ResultUrl } from "../../src/types/app";
import type { CheckSummary } from "../../src/types/report";

import { getCheckSettings, getMirrorSettings } from "../../src/lib/jobRequest";
import { CHECK_DEFAULTS, MIRROR_DEFAULTS, NUMBER_LIMITS } from "../../src/lib/optionLimits";

const SITE = "https://site.test";
const APP_SETTINGS = { browser: "auto", keepLogins: false };
const SIZE_LIMIT = { min: 1, max: Number.MAX_SAFE_INTEGER };

/** What the app says about itself, as the server does. */
export const SAMPLE_INFO: AppInfo = {
	name: "WebSpider Link Sleuth",
	version: "1.2.3",
	browsers: [{ id: "chrome", name: "Google Chrome" }],
	places: [{ id: "base", path: "/home/someone/WebSpiderOut" }],
	canPickFolder: false,
	defaults: {
		check: getCheckSettings(CHECK_DEFAULTS, APP_SETTINGS),
		mirror: getMirrorSettings(MIRROR_DEFAULTS, APP_SETTINGS),
	},
	limits: {
		numbers: { ...NUMBER_LIMITS, maxFileBytes: SIZE_LIMIT, maxTotalBytes: SIZE_LIMIT },
		startUrls: 20,
		runningJobs: 2,
		queuedJobs: 10,
		listItems: 100,
	},
};

/** Make a job as lists show it. */
export function makeJobView(changes: Partial<JobView> = {}): JobView {
	return {
		id: "job1",
		mode: "check",
		status: "running",
		startUrls: [`${SITE}/`],
		settings: SAMPLE_INFO.defaults[changes.mode ?? "check"],
		secretSettings: { hasUserAgent: false, headerNames: [], cookieNames: [], hasLogin: false },
		folder: "/home/someone/WebSpiderOut/check-site.test",
		createdAt: "2026-01-02T03:04:05.000Z",
		startedAt: "2026-01-02T03:04:05.000Z",
		endedAt: null,
		phase: "crawling",
		progress: { found: 10, finished: 4, broken: 0, blocked: 0, pagesRead: 2 },
		lastUrl: "",
		error: null,
		hasResult: false,
		links: null,
		...changes,
	};
}

/** Make an address of a result: a page that is missing, found once. */
export function makeResultUrl(url: string, changes: Partial<ResultUrl> = {}): ResultUrl {
	return {
		url,
		status: "broken",
		kind: "page",
		httpStatus: 404,
		title: "",
		finalUrl: null,
		problem: "HTTP 404",
		referrers: [{ from: `${SITE}/`, text: "A link", tag: "a" }],
		referrerCount: 1,
		...changes,
	};
}

/** Make a list with nothing left out. */
export function makeList<T>(items: T[], total = items.length): { total: number; items: T[] } {
	return { total, items };
}

/** Make what a check found, with a summary that fits its lists. Without changes, everything works. */
export function makeCheckResult(changes: Partial<CheckResult> = {}, summary: Partial<CheckSummary> = {}): CheckResult {
	const lists = {
		broken: makeList<ResultUrl>([]),
		blocked: makeList<ResultUrl>([]),
		unread: makeList<ResultUrl>([]),
		redirects: makeList<ResultUrl>([]),
		brokenAnchors: makeList<CheckResult["brokenAnchors"]["items"][number]>([]),
		invalidLinks: makeList<CheckResult["invalidLinks"]["items"][number]>([]),
		...changes,
	};
	return {
		mode: "check",
		partialReasons: [],
		durationMs: 2000,
		...lists,
		summary: {
			total: 20,
			ok: 18,
			broken: lists.broken.total,
			blocked: lists.blocked.total,
			redirect: lists.redirects.total,
			skipped: 0,
			unchecked: 0,
			mailto: 0,
			pagesCrawled: 6,
			pagesUnread: lists.unread.total,
			pagesPastDepth: 0,
			assetsChecked: 8,
			externalChecked: 4,
			brokenAnchors: lists.brokenAnchors.total,
			invalidLinks: lists.invalidLinks.total,
			ignoredSchemes: {},
			truncated: false,
			stopReason: null,
			isPartial: false,
			...summary,
		},
	};
}

/** Make what a copy saved. Without changes, everything was saved. */
export function makeMirrorResult(
	changes: Partial<MirrorResult> = {},
	summary: Partial<MirrorResult["summary"]> = {},
): MirrorResult {
	return {
		mode: "mirror",
		stopReason: null,
		stopError: null,
		isOldCopyKept: false,
		durationMs: 3000,
		pages: makeList([{ url: `${SITE}/`, title: "Home", relPath: "site.test/index.html", size: 1200 }]),
		errors: makeList<MirrorResult["errors"]["items"][number]>([]),
		skipped: makeList<MirrorResult["skipped"]["items"][number]>([]),
		hasMoreSkipped: false,
		...changes,
		summary: {
			pages: 12,
			assets: 40,
			bytes: 3_250_000,
			errors: 0,
			blocked: 0,
			skipped: 0,
			rewrittenFiles: 12,
			rewrittenLinks: 80,
			truncated: false,
			...summary,
		},
	};
}

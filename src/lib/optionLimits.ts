import type { CheckDefaults, MirrorDefaults, NumberLimit, NumberOption } from "../types/options";

const BYTES_PER_MB = 1024 ** 2;
const BYTES_PER_GB = 1024 ** 3;
const MS_PER_HOUR = 3_600_000;
/** An address takes about 2 KB of memory, so this many take 2 GB. */
const MOST_ADDRESSES = 1_000_000;

/** What a check and a mirror have in common. */
const CRAWL_DEFAULTS = {
	concurrency: 4,
	delayMs: 100,
	timeoutMs: 30_000,
	waitMs: 0,
	maxUrls: 5000,
	include: [],
	exclude: [],
	sameDomain: false,
	ignoreRobots: false,
	ignoreHttpsErrors: false,
	blockMedia: false,
	hasWindow: false,
	lang: "en-US",
	headers: {},
	cookies: [],
};

/** The settings of a check when the user doesn't say otherwise. */
export const CHECK_DEFAULTS: CheckDefaults = {
	...CRAWL_DEFAULTS,
	depth: null,
	noExternal: false,
	checkAnchors: true,
	checkMailto: false,
};

/** The settings of a mirror when the user doesn't say otherwise. */
export const MIRROR_DEFAULTS: MirrorDefaults = {
	...CRAWL_DEFAULTS,
	depth: 5,
	noParent: false,
	spanHosts: false,
	accept: [],
	reject: [],
	convertLinks: true,
	hostFolders: true,
	skipExisting: false,
	maxFileBytes: 100 * BYTES_PER_MB,
	maxTotalBytes: 5 * BYTES_PER_GB,
};

/** The numbers each setting can have. */
export const NUMBER_LIMITS: Readonly<Record<NumberOption, NumberLimit>> = {
	// No page is more clicks away than there are addresses.
	depth: { min: 0, max: MOST_ADDRESSES },
	// Each can be a page open in Chrome, which takes 50 MB and more.
	concurrency: { min: 1, max: 32 },
	delayMs: { min: 0, max: MS_PER_HOUR, unit: "milliseconds" },
	// Less is nearly always seconds by mistake, and then every link looks broken.
	timeoutMs: { min: 1000, max: MS_PER_HOUR, unit: "milliseconds" },
	waitMs: { min: 0, max: MS_PER_HOUR, unit: "milliseconds" },
	maxUrls: { min: 1, max: MOST_ADDRESSES },
};

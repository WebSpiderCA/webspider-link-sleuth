import type { CheckOptions, CrawlOptions } from "./crawl";
import type { MirrorOptions } from "./mirror";

/**
 * A run's settings as somebody gave them: texts from the command line, or a request of the app. The names are those of
 * `CheckOptions` and `MirrorOptions`. What is left out, or an empty text, gets its default.
 */
export type RawOptions = Readonly<Record<string, unknown>>;

/**
 * The settings that name a place on the computer. They are kept apart from the others so that a request of the app can
 * never set them: a browser's path can be any program.
 */
export type RunPlaces = Pick<CheckOptions, "outputDir"> & Pick<CrawlOptions, "browser" | "profileDir">;

/** The settings without a default. */
type NoDefault = keyof RunPlaces | "startUrls" | "userAgent";

export type CheckDefaults = Readonly<Omit<CheckOptions, NoDefault>>;
export type MirrorDefaults = Readonly<Omit<MirrorOptions, NoDefault>>;

/** The settings that are whole numbers. */
export type NumberOption = "depth" | "concurrency" | "delayMs" | "timeoutMs" | "waitMs" | "maxUrls";

/** The numbers a setting can have. Both ends count. */
export type NumberLimit = {
	min: number;
	max: number;
	/** What it counts, when that isn't clear from its name. */
	unit?: string;
};

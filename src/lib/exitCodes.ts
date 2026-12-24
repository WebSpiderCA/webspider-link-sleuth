/** What the program tells the program that started it, such as a build server. */
export const EXIT_CODES = {
	ok: 0,
	/** Only with `--fail-on-broken`. */
	brokenLinks: 1,
	wrongUsage: 2,
	/** A check that read no page, and a mirror that saved nothing, too. */
	failed: 3,
	/** What shells use for a program that ended because of Ctrl+C: 128, and 2 for the signal. */
	cancelled: 130,
} as const;

/** The same for the help, in its order. */
export const EXIT_CODE_TEXTS: ReadonlyArray<readonly [code: number, text: string]> = [
	[EXIT_CODES.ok, "Done, whatever was found"],
	[EXIT_CODES.brokenLinks, "Done, but something is broken. Only with --fail-on-broken"],
	[EXIT_CODES.wrongUsage, "The command line is wrong. Nothing was started"],
	[EXIT_CODES.failed, "Something went wrong, or not a single page could be read or saved"],
	[EXIT_CODES.cancelled, "Cancelled, such as with Ctrl+C"],
];

/** The same for the app, which Ctrl+C is the ordinary way to end. */
export const APP_EXIT_CODE_TEXTS: ReadonlyArray<readonly [code: number, text: string]> = [
	[EXIT_CODES.ok, "Ended with Ctrl+C, and every result is written"],
	[EXIT_CODES.wrongUsage, "The command line is wrong. Nothing was started"],
	[EXIT_CODES.failed, "Something went wrong, such as a port that is in use"],
	[EXIT_CODES.cancelled, "Ended at once, with a second Ctrl+C"],
];

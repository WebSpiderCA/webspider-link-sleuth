/** One `Allow` or `Disallow` line, ready to compare with an address. */
export type RobotsRule = {
	isAllow: boolean;
	/** The rule's path as octet codes (see `getOctets` in robotsParser.ts). */
	pattern: number[];
	/** True when the rule ended in `$`: it must match to the end of the address. */
	isAnchored: boolean;
};

/** What a robots.txt file says about this crawler. */
export type RobotsRules = {
	rules: RobotsRule[];
	/** Shortest time between two requests, in milliseconds. 0 when the file doesn't ask for one. */
	crawlDelayMs: number;
};

/** One HTTP answer to a request for robots.txt. */
export type RobotsResponse = {
	status: number;
	/** The `Location` header, or null when there is none. */
	location: string | null;
	body: Uint8Array;
	/** Whether the site asks to be left alone for longer than is worth waiting for. It isn't asked again then. */
	isFinal?: boolean;
};

/**
 * Makes one GET request. It doesn't follow redirects, doesn't fail on an error status, and has its own timeout: a
 * rejection means that the site gave no answer.
 */
export type RobotsFetch = (url: string) => Promise<RobotsResponse>;

/**
 * Whether robots.txt lets us request an address. "unreachable" means that the file couldn't be read, so nothing on the
 * site may be requested; its status is null when the site gave no answer at all.
 */
export type RobotsDecision =
	| { isAllowed: true }
	| { isAllowed: false; reason: "rule" }
	| { isAllowed: false; reason: "unreachable"; status: number | null; error: string };

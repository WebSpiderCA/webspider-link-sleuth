import type { RobotsRule, RobotsRules } from "../types/robots";

/** The name that robots.txt files use for this crawler, in lower case. */
const CRAWLER_NAME = "webspider";
/** The agent name for every crawler that has no group of its own. */
const ANY_CRAWLER = "*";
const MS_PER_SECOND = 1000;

// Codes in a rule's or an address's octets. Real octets are 0 to 255, so these can't be mistaken for one.
/** A `*` in a rule: any number of octets. */
const WILDCARD = -1;
/** Added to a "/" or "?" that was written escaped, which in a path isn't the same as a plain one. */
const ESCAPED_FLAG = 256;

const SLASH = 0x2f;
const QUESTION_MARK = 0x3f;

/** Covers robots.txt itself, however it is escaped. RFC 9309 always allows it. */
const ROBOTS_PATH_RULE = parseRule("/robots.txt$", true);

/** One group of robots.txt: the crawlers it names, and what it says to them. */
type RobotsGroup = RobotsRules & { agents: string[] };

/**
 * Split text into octets, so that a character and its %XX form compare as equal. Only "/" and "?" keep a mark when they
 * were escaped.
 * @param text Part of an address, or of a rule
 * @return Octet codes
 */
function getOctets(text: string): number[] {
	const octets: number[] = [];
	for (const [part, hex] of text.matchAll(/%([0-9a-f]{2})|[^%]+|%/gi)) {
		if (hex === undefined) {
			for (const octet of new TextEncoder().encode(part)) octets.push(octet);
			continue;
		}
		const octet = Number.parseInt(hex, 16);
		octets.push(octet === SLASH || octet === QUESTION_MARK ? octet + ESCAPED_FLAG : octet);
	}
	return octets;
}

/**
 * Turn the value of an `Allow` or `Disallow` line into a rule.
 * @param value The path, with `*` for anything and a final `$` for the end of the address
 * @param isAllow True for an `Allow` line
 * @return The rule
 */
function parseRule(value: string, isAllow: boolean): RobotsRule {
	const isAnchored = value.endsWith("$");
	const path = isAnchored ? value.slice(0, -1) : value;
	const pattern: number[] = [];
	for (const [index, piece] of path.split("*").entries()) {
		if (index > 0) pattern.push(WILDCARD);
		for (const octet of getOctets(piece)) pattern.push(octet);
	}
	return { isAllow, pattern, isAnchored };
}

/**
 * Read the crawler name on a `User-agent` line, without a version or anything else after it.
 * @param value The line's value, such as "WebSpider/1.0"
 * @return The name in lower case
 */
function parseAgent(value: string): string {
	return value.split(/[\s/]/, 1)[0].toLowerCase();
}

/**
 * Read a robots.txt file into groups. Lines that aren't understood are left out and don't end a group.
 * @param text The file's text
 * @return The groups, in file order
 */
function parseGroups(text: string): RobotsGroup[] {
	const groups: RobotsGroup[] = [];
	let group: RobotsGroup | null = null;
	// Several User-agent lines in a row share one group; the first one after a rule starts the next group.
	let hasRules = false;

	for (const rawLine of text.split(/\r\n|\r|\n/)) {
		const line = rawLine.split("#", 1)[0];
		const colon = line.indexOf(":");
		if (colon === -1) continue;
		const key = line.slice(0, colon).trim().toLowerCase();
		const value = line.slice(colon + 1).trim();

		if (key === "user-agent") {
			if (!group || hasRules) {
				group = { agents: [], rules: [], crawlDelayMs: 0 };
				groups.push(group);
				hasRules = false;
			}
			group.agents.push(parseAgent(value));
		} else if (!group) {
			continue;
		} else if (key === "allow" || key === "disallow") {
			hasRules = true;
			// An empty value matches nothing: "Disallow:" is the usual way to write "everything is allowed".
			if (value !== "") group.rules.push(parseRule(value, key === "allow"));
		} else if (key === "crawl-delay") {
			hasRules = true;
			const delayMs = Math.round(Number.parseFloat(value) * MS_PER_SECOND);
			if (Number.isFinite(delayMs)) group.crawlDelayMs = Math.max(group.crawlDelayMs, delayMs);
		}
	}
	return groups;
}

/**
 * Read what a robots.txt file says about this crawler: the groups that name it, or else those for every crawler.
 * @param text The file's text
 * @return The rules and crawl delay of those groups together. No rules means that everything is allowed
 */
export function parseRobots(text: string): RobotsRules {
	const groups = parseGroups(text);
	const ownGroups = groups.filter((group) => group.agents.includes(CRAWLER_NAME));
	const chosen = ownGroups.length > 0 ? ownGroups : groups.filter((group) => group.agents.includes(ANY_CRAWLER));
	return {
		rules: chosen.flatMap((group) => group.rules),
		crawlDelayMs: chosen.reduce((longest, group) => Math.max(longest, group.crawlDelayMs), 0),
	};
}

/**
 * Compare a rule with an address. After a mismatch it goes back to the latest `*` only: an earlier one can't do better,
 * and trying them all would let a crafted rule stall the crawl.
 * @param rule The rule
 * @param address The address's path and query as octets
 * @return True when the rule covers the address
 */
function isRuleMatch(rule: RobotsRule, address: number[]): boolean {
	const { pattern, isAnchored } = rule;
	const plainQuestionMark = address.indexOf(QUESTION_MARK);
	const queryStart = plainQuestionMark === -1 ? address.length : plainQuestionMark + 1;
	let patternIndex = 0;
	let addressIndex = 0;
	let wildcardIndex = -1;
	// Where in the address the part after the latest wildcard is being tried.
	let retryIndex = 0;

	while (patternIndex < pattern.length || (isAnchored && addressIndex < address.length)) {
		const expected = pattern[patternIndex];
		const actual = address[addressIndex];
		if (expected === WILDCARD) {
			wildcardIndex = patternIndex++;
			retryIndex = addressIndex;
			continue;
		}
		const hasBoth = patternIndex < pattern.length && addressIndex < address.length;
		// In the query, "/" and "?" mean the same escaped or not.
		const isSame =
			expected === actual || (addressIndex >= queryStart && expected % ESCAPED_FLAG === actual % ESCAPED_FLAG);
		if (hasBoth && isSame) {
			patternIndex++;
			addressIndex++;
			continue;
		}
		if (wildcardIndex === -1 || retryIndex >= address.length) return false;
		retryIndex++;
		patternIndex = wildcardIndex + 1;
		addressIndex = retryIndex;
	}
	return true;
}

/**
 * Check an address against the rules. The longest rule that matches decides, and `Allow` wins a tie.
 * @param rules The rules for this crawler
 * @param url The address. Only its path and query count
 * @return True when it may be requested, also when no rule matches
 */
export function isPathAllowed(rules: RobotsRule[], url: URL): boolean {
	if (isRuleMatch(ROBOTS_PATH_RULE, getOctets(url.pathname))) return true;
	const address = getOctets(url.pathname + url.search);
	let longest = -1;
	let isAllowed = true;
	for (const rule of rules) {
		const length = rule.pattern.length + (rule.isAnchored ? 1 : 0);
		const isStronger = length > longest || (length === longest && rule.isAllow && !isAllowed);
		if (!isStronger || !isRuleMatch(rule, address)) continue;
		longest = length;
		isAllowed = rule.isAllow;
	}
	return isAllowed;
}

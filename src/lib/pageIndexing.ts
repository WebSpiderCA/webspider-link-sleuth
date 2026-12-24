/** What asks search engines to leave a page out. "none" means "noindex, nofollow". */
const NOINDEX_RULES: ReadonlySet<string> = new Set(["noindex", "none"]);
/** The rules that have a value after a colon. Any other name before one is that of the robot the rules are for. */
const RULES_WITH_VALUE: ReadonlySet<string> = new Set([
	"max-snippet",
	"max-image-preview",
	"max-video-preview",
	"unavailable_after",
]);
/** What separates two rules. A header sent twice arrives with a comma or a line break between its values. */
const RULE_SEPARATOR_PATTERN = /[,\n]/;
/** A name before a colon, and what follows it. A name has no spaces: "21 Oct 2030 07" is the middle of a date. */
const NAMED_RULE_PATTERN = /^\s*([^\s:]+)\s*:(.*)$/s;

/**
 * Check whether an `X-Robots-Tag` header, or the content of a `<meta name="robots">`, asks every search engine to leave
 * the page out. Rules for one robot, such as `googlebot: noindex`, don't count.
 * @param rules The header or the content, such as "noindex, nofollow"
 * @return True when it does
 */
export function isNoindex(rules: string): boolean {
	let isForAll = true;
	for (const part of rules.toLowerCase().split(RULE_SEPARATOR_PATTERN)) {
		const [, name, rest] = NAMED_RULE_PATTERN.exec(part) ?? [];
		const isNamed = name !== undefined && !RULES_WITH_VALUE.has(name);
		// The rules after a robot's name, up to the next name, are for that robot.
		if (isNamed) isForAll = false;
		const words = (isNamed ? rest : part).trim().split(/\s+/);
		if (isForAll && words.some((word) => NOINDEX_RULES.has(word))) return true;
	}
	return false;
}

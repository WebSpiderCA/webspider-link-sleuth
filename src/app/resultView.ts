import type { CheckResult } from "../types/app";
import type { Verdict } from "./jobTexts";

import { cleanText, make, makeCounts } from "./dom";
import { formatCount } from "./jobTexts";
import { getAnchorRepairs, getInvalidRepairs, getUrlRepairs } from "./repairs";
import { makeRepairSection } from "./resultList";

/**
 * Make the sentence a result comes down to, with what is missing.
 * @param verdict The sentence
 * @param title What the reasons are about
 * @param reasons One sentence each
 * @return The element
 */
export function makeVerdict({ text, tone }: Verdict, title: string, reasons: readonly string[]): HTMLElement {
	const list = make("ul", {}, ...reasons.map((reason) => make("li", {}, cleanText(reason))));
	return make(
		"div",
		{ class: `verdict ${tone}` },
		make("p", { class: "verdict-text" }, text),
		reasons.length ? make("p", {}, title) : null,
		reasons.length ? list : null,
	);
}

/**
 * Make what a link check found: what is to be repaired first, then what isn't known, then the rest.
 * @param result The result
 * @param reportAddress The whole report, or null
 * @return The elements
 */
export function makeCheckSections(result: CheckResult, reportAddress: string | null): (HTMLElement | null)[] {
	const { summary, broken, brokenAnchors, invalidLinks, blocked, unread, redirects } = result;
	const makeLead = (total: number, title: string, help: string): Parameters<typeof makeRepairSection>[1] => ({
		title,
		help,
		total,
		reportAddress,
	});
	return [
		makeCounts([
			["Links and files", formatCount(summary.total), ""],
			["Pages read", formatCount(summary.pagesCrawled), ""],
			["Broken", formatCount(summary.broken), summary.broken ? "bad" : ""],
			["Blocked", formatCount(summary.blocked), summary.blocked ? "warn" : ""],
			["Redirects", formatCount(summary.redirect), ""],
			["Left out", formatCount(summary.skipped + summary.unchecked), ""],
		]),
		makeRepairSection(
			getUrlRepairs(broken.items),
			makeLead(broken.total, "Broken links", "These don't work. Correct or remove them on the pages below each."),
		),
		makeRepairSection(
			getAnchorRepairs(result),
			makeLead(
				brokenAnchors.total,
				"Links to a missing part of a page",
				"The page opens, but at its top, not at the part that the link names.",
			),
			brokenAnchors.items.length,
		),
		makeRepairSection(
			getInvalidRepairs(result),
			makeLead(invalidLinks.total, "Mistyped addresses", "These aren't addresses at all, so nobody can follow them."),
			invalidLinks.items.length,
		),
		makeRepairSection(
			getUrlRepairs(blocked.items),
			makeLead(
				blocked.total,
				"Blocked",
				"These sites turned the checker away, so nobody knows whether the links work. Open them yourself to see.",
			),
		),
		makeRepairSection(
			getUrlRepairs(unread.items),
			makeLead(
				unread.total,
				"Pages that couldn't be read",
				"These pages opened, but links on them may be missing from this result.",
			),
		),
		makeRepairSection(
			getUrlRepairs(redirects.items, ({ finalUrl }) => `Leads to ${finalUrl ?? "another address"}`),
			{
				...makeLead(
					redirects.total,
					"Redirects",
					"These work, but lead to another address. Link straight to that one when the move is for good.",
				),
				isClosed: true,
			},
		),
	];
}

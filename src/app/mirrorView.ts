import type { MirrorResult } from "../types/app";
import type { MirrorError, MirrorSkipReason } from "../types/mirror";

import { formatBytes } from "../lib/format";
import { cleanText, make, makeCounts, makeLink } from "./dom";
import { countThings, formatCount } from "./jobTexts";
import { describeProblem, describeSkipReason } from "./problemTexts";
import { makeSection } from "./resultList";

/** The addresses shown for each reason why something was left out. */
const MAX_SKIPPED_EXAMPLES = 5;

/**
 * Make what a copy saved, and first what it couldn't.
 * @param result The result
 * @return The elements
 */
export function makeMirrorSections(result: MirrorResult): (HTMLElement | null)[] {
	const { summary, errors, skipped, pages, hasMoreSkipped } = result;
	const failed = errors.items.filter((error) => error.result === "failed");
	const blocked = errors.items.filter((error) => error.result === "blocked");
	return [
		makeCounts([
			["Pages", formatCount(summary.pages), ""],
			["Other files", formatCount(summary.assets), ""],
			["Size", formatBytes(summary.bytes), ""],
			["Not saved", formatCount(summary.errors), summary.errors ? "bad" : ""],
			["Blocked", formatCount(summary.blocked), summary.blocked ? "warn" : ""],
			["Left out", `${formatCount(summary.skipped)}${hasMoreSkipped ? "+" : ""}`, ""],
		]),
		makeSection(failed.map(makeErrorRow), {
			title: "Not saved",
			help: "The site didn't give these. In the copy, links to them lead to the live site.",
			total: summary.errors,
			reportAddress: null,
		}),
		makeSection(blocked.map(makeErrorRow), {
			title: "Blocked",
			help: "The site turned this app away for these. You may still be able to open them yourself.",
			total: summary.blocked,
			reportAddress: null,
		}),
		makeSkippedSection(result),
		makeSection(
			pages.items.map(({ url, title, relPath }) =>
				make(
					"li",
					{},
					make("p", { class: "address" }, makeLink(url, cleanText(title || url))),
					make("p", { class: "help path" }, cleanText(relPath)),
				),
			),
			{
				title: "Saved pages",
				help: "The names below are the files in the copy's folder.",
				total: pages.total,
				reportAddress: null,
				isClosed: true,
			},
		),
		skipped.total > skipped.items.length || pages.total > pages.items.length
			? make("p", { class: "help" }, "The whole lists are in the file mirror.json in the folder.")
			: null,
	];
}

/** Make the row of an address that couldn't be saved. */
function makeErrorRow({ url, error }: MirrorError): HTMLElement {
	return make(
		"li",
		{},
		make("p", { class: "address" }, makeLink(url)),
		make("p", { class: "problem" }, cleanText(describeProblem(error))),
	);
}

/** Make the section of what was left out on purpose: one row for each reason. */
function makeSkippedSection({ skipped }: MirrorResult): HTMLElement | null {
	const groups = new Map<MirrorSkipReason, string[]>();
	for (const { url, reason } of skipped.items) groups.set(reason, [...(groups.get(reason) ?? []), url]);
	const rows = [...groups].map(([reason, urls]) =>
		make(
			"li",
			{},
			make("p", { class: "problem" }, describeSkipReason(reason)),
			make("ul", {}, ...urls.slice(0, MAX_SKIPPED_EXAMPLES).map((url) => make("li", {}, makeLink(url)))),
			urls.length > MAX_SKIPPED_EXAMPLES
				? make(
						"p",
						{ class: "help" },
						`and ${countThings(urls.length - MAX_SKIPPED_EXAMPLES, "more address", "more addresses")}`,
					)
				: null,
		),
	);
	return makeSection(
		rows,
		{
			title: "Left out",
			help: "Your settings, a limit or the site's own rules kept these out of the copy.",
			total: skipped.total,
			reportAddress: null,
			isClosed: true,
		},
		skipped.items.length,
	);
}

import type { RunSummary } from "../types/commandLine";
import type { MirrorOutcome, MirrorSummary } from "../types/mirror";
import type { CheckReport, CheckSummary, StopReason } from "../types/report";
import type { CheckOutcome } from "./checkProcessor";

import { dirname } from "node:path";

import { getPartialReasons } from "./checkReport";
import { EXIT_CODES } from "./exitCodes";
import { formatBytes, formatDuration, formatQuantity, toSingleLine } from "./format";
import { redactText } from "./redact";

/** How wide the labels of a summary are. */
const LABEL_WIDTH = 12;
/** Characters that JSON may hold as they are, but that control a terminal, start a new line or turn the text around. */
const TERMINAL_CHARACTER_PATTERN = /[\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g;

/** A line of a summary: what it is about, and what it says. Null leaves it out. */
type SummaryRow = [label: string, text: string | null];
/** A number and what it counts. The name for several is left out when it is the same, as in "2 broken". */
type Count = readonly [count: number, name: string, plural?: string];

/**
 * Say how a check ended.
 * @param outcome The check's report and files
 * @param failOnBroken Whether something broken counts as a failure
 * @return What to print, and the exit code
 */
export function getCheckSummary({ report, files }: CheckOutcome, failOnBroken: boolean): RunSummary {
	const { summary, startUrls, durationMs, stopReason } = report;
	const isBroken = failOnBroken && hasBrokenLinks(summary);
	const isEmpty = hasReadNothing(report);
	return {
		lines: renderRows(`${stopReason ? "Check ended early" : "Check done"} after ${formatDuration(durationMs)}`, [
			["Start", describeStart(startUrls)],
			[
				"Addresses",
				`${summary.total}: ` +
					joinCounts([
						[summary.ok, "ok"],
						[summary.broken, "broken"],
						[summary.blocked, "blocked"],
						[summary.redirect, "redirect", "redirects"],
						[summary.skipped, "skipped"],
						[summary.unchecked, "not checked"],
					]),
			],
			["Pages", `${summary.pagesCrawled} read`],
			["Note", isEmpty ? "No page could be read, so the site's links weren't checked." : null],
			[
				"Also",
				joinCounts([
					[summary.brokenAnchors, "broken anchor", "broken anchors"],
					[summary.invalidLinks, "invalid address", "invalid addresses"],
				]) || null,
			],
			...getPartialReasons(report).map((reason): SummaryRow => ["Partial", reason]),
			["Report", files.html],
			["JSON", files.json],
		]),
		json: { mode: report.mode, startUrls, stopReason, summary, output: dirname(files.json), files },
		exitCode:
			getStopCode(stopReason) ?? (isBroken ? EXIT_CODES.brokenLinks : isEmpty ? EXIT_CODES.failed : EXIT_CODES.ok),
	};
}

/**
 * Say how a mirror ended.
 * @param outcome The mirror's manifest and files
 * @return What to print, and the exit code
 */
export function getMirrorSummary(outcome: MirrorOutcome): RunSummary {
	const { manifest, manifestPath, homePath, isOldCopyKept } = outcome;
	const { summary, startUrls, durationMs, stopReason } = manifest;
	const output = dirname(manifestPath);
	// Nothing at all isn't a copy: the site doesn't answer, or turned the tool away.
	const isEmpty = manifest.entries.length === 0 && !isOldCopyKept;
	return {
		lines: renderRows(`${stopReason ? "Mirror ended early" : "Mirror done"} after ${formatDuration(durationMs)}`, [
			["Start", describeStart(startUrls)],
			[
				"Saved",
				isOldCopyKept
					? null
					: `${formatQuantity(summary.pages, "page")}, ${formatQuantity(summary.assets, "file")}, ` +
						formatBytes(summary.bytes),
			],
			["Not saved", describeUnsaved(summary)],
			...getMirrorNotes(outcome).map((note): SummaryRow => ["Note", note]),
			["Folder", output],
			["Open", homePath],
			["List", manifestPath],
		]),
		json: {
			mode: manifest.mode,
			startUrls,
			stopReason,
			summary,
			output,
			files: { manifest: manifestPath, home: homePath },
			isOldCopyKept,
		},
		exitCode: getStopCode(stopReason) ?? (isEmpty ? EXIT_CODES.failed : EXIT_CODES.ok),
	};
}

/**
 * Write what `--json` prints.
 * @param json The summary
 * @return The JSON, safe to show in a terminal
 */
export function renderSummaryJson(json: object): string {
	return JSON.stringify(json, null, 2).replace(
		TERMINAL_CHARACTER_PATTERN,
		(character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}

/** Check whether a check found something to repair, or couldn't look for it. A blocked link may well work. */
function hasBrokenLinks({ broken, brokenAnchors, invalidLinks, pagesUnread }: CheckSummary): boolean {
	return broken + brokenAnchors + invalidLinks + pagesUnread > 0;
}

/**
 * Check whether a check read no page, whatever the reason. It can say nothing about the site's links then.
 * @param report The check's report
 * @return True when it read none. False also when a start address is a file that works, such as a PDF: it has no links
 */
function hasReadNothing({ summary, urls }: CheckReport): boolean {
	return summary.pagesCrawled === 0 && !urls.some(({ status, kind }) => status === "ok" && kind === "asset");
}

/** Say what a user should know about a mirror besides its numbers. */
function getMirrorNotes({ manifest, homePath, isOldCopyKept }: MirrorOutcome): string[] {
	const { stopReason, stopError, startUrls, errors, summary } = manifest;
	const notes: string[] = [];
	if (stopReason === "cancelled") notes.push("The mirror was cancelled before it was done.");
	if (stopReason === "failed") notes.push(`Something went wrong: ${stopError ?? "unknown error"}`);
	if (isOldCopyKept) notes.push("The finished copy that was in the folder is still there, unchanged.");
	if (homePath === null && !isOldCopyKept) {
		const startError = errors.find(({ url }) => url === startUrls[0]);
		notes.push(`The start address wasn't saved${startError ? `: ${startError.error}` : "."}`);
	}
	if (summary.truncated) notes.push("A limit was reached (--max-urls or --max-total-size), so some was left out.");
	return notes;
}

/** Say how many addresses weren't saved, or null when all were. */
function describeUnsaved({ errors, blocked, skipped }: MirrorSummary): string | null {
	const counts: Count[] = [
		[errors, "failed"],
		[blocked, "blocked"],
		[skipped, "skipped"],
	];
	return joinCounts(counts) || null;
}

/** Get the exit code of a run that ended early, or null when it ran to its end. */
function getStopCode(stopReason: StopReason | null): number | null {
	if (stopReason === null) return null;
	return stopReason === "cancelled" ? EXIT_CODES.cancelled : EXIT_CODES.failed;
}

/** Say where a run started. The query of an address can hold a secret. */
function describeStart(startUrls: readonly string[]): string {
	const more = startUrls.length > 1 ? ` (and ${startUrls.length - 1} more)` : "";
	return redactText(startUrls[0]) + more;
}

/** Write the counts that aren't 0, with commas between. */
function joinCounts(counts: readonly Count[]): string {
	return counts
		.filter(([count]) => count > 0)
		.map(([count, name, plural = name]) => formatQuantity(count, name, plural))
		.join(", ");
}

/**
 * Write a summary.
 * @param title Its first line
 * @param rows The rows below it
 * @return The lines. Nothing in them can start a new line or control the terminal
 */
function renderRows(title: string, rows: readonly SummaryRow[]): string[] {
	const lines = rows
		.filter((row): row is [string, string] => row[1] !== null)
		.map(([label, text]) => `  ${`${label}:`.padEnd(LABEL_WIDTH)}${cleanText(text)}`);
	return [title, ...lines];
}

/** Remove line breaks and terminal codes. Two spaces stay two: a path can have them. */
function cleanText(text: string): string {
	return text.split(" ").map(toSingleLine).join(" ");
}

import type { CheckReport, ReportData } from "../types/report";

import { createHash } from "node:crypto";

import { APP_NAME } from "./appInfo";
import { getPartialReasons } from "./checkReport";
import { escapeHtml, toScriptJson } from "./escape";
import { formatDuration } from "./format";
import { buildReportData } from "./reportData";
import { renderJson } from "./reportJson";
import { runReportScript } from "./reportScript";
import { REPORT_STYLES } from "./reportStyles";
import { showSiteTree } from "./reportTree";
import { getSafeHref } from "./url";

/** The start addresses shown at the top. A check can have thousands. */
const MAX_START_URLS = 5;
/** The part of an ISO 8601 time that people need: the day, hour and minute. */
const TIME_PATTERN = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)/;

/** The logo, `assets/mark-light.svg` and `mark-dark.svg`, with its colours in the styles so that it follows the theme. */
const LOGO = `<svg viewBox="0 0 200 200" fill="none" aria-hidden="true">
<path class="logo-web" d="M133.0,133.0L144,144" stroke-width="12"/>
<path class="logo-line" d="M144,144L171,171" stroke-width="23" stroke-linecap="round"/>
<circle class="logo-glass" cx="86" cy="86" r="63" stroke-width="11"/>
<g transform="translate(86 86) scale(0.585) translate(-110 -100)" stroke-linecap="round" stroke-linejoin="round">
<path class="logo-web" d="M110,100L194,100M110,100L155.8,145.8M110,100L110,148M110,100L64.2,145.8M110,100L26,100M110,100L64.2,54.2M110,100L110,52M110,100L155.8,54.2M66,52L154,52M66,148L154,148M126,100Q123.3,105.51 121.31,111.31Q115.51,113.3 110,116Q104.49,113.3 98.69,111.31Q96.7,105.51 94,100Q96.7,94.49 98.69,88.69Q104.49,86.7 110,84Q115.51,86.7 121.31,88.69Q123.3,94.49 126,100ZM142,100Q136.61,111.02 132.63,122.63Q121.02,126.61 110,132Q98.98,126.61 87.37,122.63Q83.39,111.02 78,100Q83.39,88.98 87.37,77.37Q98.98,73.39 110,68Q121.02,73.39 132.63,77.37Q136.61,88.98 142,100Z" stroke-width="3"/>
<path class="logo-line" d="M66,52L26,100L66,148M154,52L194,100L154,148" stroke-width="16"/>
</g></svg>`;

/** A section of the report. Its list is filled by the report's script. */
type Section = {
	/** The section's id is `list-<id>`. */
	id: string;
	title: string;
	/** What the list means. */
	text: string;
	getCount: (data: ReportData) => number;
	/** Shown when the list is empty. Without it, an empty section is left out. */
	emptyText?: string;
};

/** The report's lists, in the order they are shown. */
const SECTIONS: readonly Section[] = [
	{
		id: "broken",
		title: "Broken links",
		text: "These don't work.",
		getCount: (data) => data.lists.broken.length,
		emptyText: "No broken links found.",
	},
	{
		id: "blocked",
		title: "Blocked",
		text: "These sites turned the checker away, so their links may work. Open them yourself to see.",
		getCount: (data) => data.lists.blocked.length,
	},
	{
		id: "anchors",
		title: "Broken anchors",
		text: "These pages work, but the part of the page that the link names isn't there.",
		getCount: (data) => data.anchors.length,
	},
	{
		id: "invalid",
		title: "Invalid addresses",
		text: "These links have an address that no browser can open.",
		getCount: (data) => data.invalidLinks.length,
	},
	{
		id: "unread",
		title: "Pages that couldn't be read",
		text: "These pages opened, but all or some of their links are missing from this report.",
		getCount: (data) => data.lists.unread.length,
	},
	{
		id: "skipped",
		title: "Not checked",
		text: "The checker didn't get to these, wasn't to open them, or couldn't tell whether they work.",
		getCount: (data) => data.lists.skipped.length,
	},
	{
		id: "redirects",
		title: "Redirects",
		text: "These work, but lead to another address. The numbers are the site's answers at each step.",
		getCount: (data) => data.lists.redirects.length,
	},
	{
		id: "mailto",
		title: "Mail links",
		text: "The mail addresses found on the site.",
		getCount: (data) => data.lists.mailto.length,
	},
	{
		id: "all",
		title: "All addresses",
		text: "Everything the checker found.",
		getCount: (data) => data.lists.all.length,
		emptyText: "No addresses found.",
	},
	{
		id: "pages",
		title: "Site pages",
		text: "The pages in sitemap.xml, by folder.",
		getCount: (data) => data.pages.length,
		emptyText: "No pages found.",
	},
];

/**
 * Write the report as one HTML file that needs nothing else, not even a connection.
 * @param report The report
 * @return The file, in pieces
 */
export function* renderHtmlReport(report: CheckReport): Generator<string> {
	const data = buildReportData(report);
	const script = getScript();
	const sections = SECTIONS.filter((section) => section.emptyText !== undefined || section.getCount(data) > 0);
	yield `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${getSecurityPolicy(script)}">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="data:,">
<title>${escapeHtml(getTitle(report))}</title>
<style>${REPORT_STYLES}</style>
</head>
<body>
<a class="skip" href="#content">Skip to the results</a>
${renderHeader(report)}
<main id="content" tabindex="-1">
${renderNotice(report)}
${renderCounts(report)}
<noscript><p class="notice">The lists need JavaScript. The files urls.csv and broken.txt have the same links.</p></noscript>
<nav aria-label="Lists"><ul>
${sections.map(({ id, title }) => `<li><a href="#list-${id}">${title}</a></li>`).join("\n")}
</ul></nav>
${sections.map((section) => renderSection(section, data, report)).join("\n")}
${renderSettings(report)}
</main>
<footer>Made by ${escapeHtml(APP_NAME)} ${escapeHtml(report.version)}</footer>
<script type="application/json" id="report-data">`;
	yield* renderJson(data, toScriptJson);
	yield `</script>
<script>${script}</script>
</body>
</html>
`;
}

/**
 * Get the code that runs in the report. The two functions use nothing outside themselves, so their own text is enough.
 * @return The script
 */
function getScript(): string {
	// Browsers read every line end as "\n", and the script's hash must fit what they read.
	return `(${String(runReportScript)})(${String(showSiteTree)});`.replaceAll("\r\n", "\n");
}

/**
 * Get the rules that keep anything from the crawled site from running or loading: only our own script and styles may.
 * @param script The report's script
 * @return The Content-Security-Policy
 */
function getSecurityPolicy(script: string): string {
	return [
		"default-src 'none'",
		`script-src '${getSourceHash(script)}'`,
		`style-src '${getSourceHash(REPORT_STYLES)}'`,
		// For the empty icon, which stops browsers from asking a server for one.
		"img-src data:",
		"base-uri 'none'",
		"form-action 'none'",
		"require-trusted-types-for 'script'",
		"trusted-types 'none'",
	].join("; ");
}

/**
 * Get the hash that allows one script or style element.
 * @param source What is in the element
 * @return The hash as a Content-Security-Policy writes it, without quotes
 */
function getSourceHash(source: string): string {
	return `sha256-${createHash("sha256").update(source).digest("base64")}`;
}

/**
 * Get the report's title, for the browser's tab.
 * @param report The report
 * @return The title, with the first site's name
 */
function getTitle(report: CheckReport): string {
	const start = report.startUrls[0] ?? "";
	const site = URL.canParse(start) ? new URL(start).host : start;
	return `Link report: ${site} - ${APP_NAME}`;
}

/**
 * Write the top of the page: the logo, what was checked, and when.
 * @param report The report
 * @return The HTML
 */
function renderHeader(report: CheckReport): string {
	const starts = report.startUrls.slice(0, MAX_START_URLS).map(renderLink);
	const moreCount = report.startUrls.length - starts.length;
	if (moreCount > 0) starts.push(`and ${formatCount(moreCount)} more`);
	const time = TIME_PATTERN.exec(report.startedAt);
	const startedAt = time ? `${time[1]} ${time[2]} UTC` : report.startedAt;
	return `<header>
<div class="brand">${LOGO}<div>
<h1>Link report</h1>
<p>${starts.join("<br>")}</p>
</div></div>
<p class="muted">Started ${escapeHtml(startedAt)}, took ${escapeHtml(formatDuration(report.durationMs))}</p>
</header>`;
}

/**
 * Write why the report is partial, if it is.
 * @param report The report
 * @return The HTML, or "" for a complete report
 */
function renderNotice(report: CheckReport): string {
	const reasons = getPartialReasons(report);
	if (!reasons.length) return "";
	const items = reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join("");
	return `<div class="notice"><strong>This report is partial.</strong><ul>${items}</ul></div>`;
}

/**
 * Write the report's numbers. Problems that weren't found are left out, except broken links.
 * @param report The report
 * @return The HTML
 */
function renderCounts(report: CheckReport): string {
	const { summary } = report;
	const counts: [label: string, count: number, className: "" | "bad" | "warn", isAlwaysShown: boolean][] = [
		["Addresses", summary.total, "", true],
		["OK", summary.ok, "", true],
		["Broken", summary.broken, "bad", true],
		["Blocked", summary.blocked, "warn", false],
		["Broken anchors", summary.brokenAnchors, "bad", false],
		["Invalid addresses", summary.invalidLinks, "bad", false],
		["Pages not read", summary.pagesUnread, "warn", false],
		["Not checked", summary.unchecked, "warn", false],
		["Skipped", summary.skipped, "", false],
		["Redirects", summary.redirect, "", true],
		["Pages read", summary.pagesCrawled, "", true],
		["Past --depth", summary.pagesPastDepth, "", false],
		["Files checked", summary.assetsChecked, "", true],
		["Other sites", summary.externalChecked, "", true],
		["Mail links", summary.mailto, "", false],
	];
	const items = counts
		.filter(([, count, , isAlwaysShown]) => isAlwaysShown || count > 0)
		.map(([label, count, className]) => {
			const start = count && className ? `<div class="${className}">` : "<div>";
			return `${start}<dt>${label}</dt><dd>${formatCount(count)}</dd></div>`;
		});
	return `<dl class="counts">\n${items.join("\n")}\n</dl>`;
}

/**
 * Write a section, with an empty place for its list.
 * @param section The section
 * @param data The data its list comes from
 * @param report The report
 * @return The HTML
 */
function renderSection(section: Section, data: ReportData, report: CheckReport): string {
	const count = section.getCount(data);
	const text = count ? section.text : (section.emptyText ?? "");
	// The check keeps only the first invalid links.
	const total = section.id === "invalid" ? report.summary.invalidLinks : count;
	const cut = total > count ? ` The first ${formatCount(count)} are shown.` : "";
	return `<section id="list-${section.id}">
<h2>${section.title} <span class="count">${formatCount(total)}</span></h2>
<p class="muted">${text}${cut}</p>
<div class="list"></div>
</section>`;
}

/**
 * Write the settings of the check, and what it can't check.
 * @param report The report
 * @return The HTML
 */
function renderSettings(report: CheckReport): string {
	const settings = Object.entries(report.options).map(([name, value]) => [name, formatSetting(value)]);
	const schemes = Object.entries(report.ignoredSchemes).map(([scheme, count]) => `${scheme} ${formatCount(count)}`);
	if (schemes.length) settings.push(["Links of other kinds, not checked", schemes.join(", ")]);
	const items = settings.map(([name, value]) => `<dt>${escapeHtml(name)}</dt><dd>${escapeHtml(value)}</dd>`);
	return `<section id="settings">
<details><summary><h2>Settings</h2></summary>
<dl class="settings">
${items.join("\n")}
</dl></details>
</section>`;
}

/**
 * Write a setting's value for people.
 * @param value The value. A report read from a file can hold anything
 * @return The text
 */
function formatSetting(value: unknown): string {
	if (value === null) return "no limit";
	if (typeof value === "boolean") return value ? "yes" : "no";
	if (Array.isArray(value)) return value.length ? value.join(", ") : "none";
	return String(value);
}

/**
 * Write an address as a link, when that is safe.
 * @param address The address
 * @return The HTML
 */
function renderLink(address: string): string {
	const href = getSafeHref(address);
	const text = escapeHtml(address);
	return href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${text}</a>` : text;
}

/**
 * Write a number with commas between its thousands.
 * @param count The number
 * @return The text
 */
function formatCount(count: number): string {
	return count.toLocaleString("en");
}

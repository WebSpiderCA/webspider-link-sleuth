import type { CheckSettings, JobMode, MirrorSettings, SecretSettings } from "../types/app";

/** The name of any setting of a job. */
export type SettingName = keyof CheckSettings | keyof MirrorSettings | keyof SecretSettings;

/**
 * How a setting is typed. "seconds" is kept in milliseconds; "lines" is a list with one item on each line; "headers" and
 * "cookies" are such lists with a name and a value in each.
 */
export type FieldKind =
	"number" | "seconds" | "size" | "text" | "lines" | "extensions" | "switch" | "browser" | "headers" | "cookies";

/** The headings under "More settings", in their order. */
export const FIELD_GROUPS = {
	scope: "Which pages",
	links: "What to look at",
	copy: "The copy",
	speed: "Speed",
	browser: "The browser",
	login: "Signing in",
} as const;

/** A setting as the form shows it. */
export type SettingField = {
	name: SettingName;
	kind: FieldKind;
	/** The kind of job that has it. Both when it is left out. */
	mode?: JobMode;
	/** Its heading, or "front" for the few that are always in sight. */
	group: keyof typeof FIELD_GROUPS | "front";
	label: string;
	/** One line that says what it is for. */
	help: string;
	/** The switch is on when the setting is off, so that the label says what happens. */
	isInverted?: boolean;
	/** What an empty field means, when that isn't the default. */
	emptyValue?: null;
	/** What an empty field shows. */
	placeholder?: string;
	/** Its value can be a secret: it is never filled in from an earlier job. */
	isSecret?: boolean;
};

/** Every setting of the form, by its heading. Defaults and limits aren't here: the server says them. */
const GROUPED_FIELDS: Readonly<Record<SettingField["group"], readonly Omit<SettingField, "group">[]>> = {
	front: [
		{
			name: "depth",
			kind: "number",
			label: "Clicks from the start page",
			help: "How far to follow links. 0 is only the start page.",
			emptyValue: null,
			placeholder: "No limit",
		},
		{
			name: "noExternal",
			kind: "switch",
			mode: "check",
			label: "Check links to other websites too",
			help: "Those pages are only checked. Their own links aren't followed.",
			isInverted: true,
		},
		{
			name: "noParent",
			kind: "switch",
			mode: "mirror",
			label: "Only this folder of the site",
			help: "Take pages in the start address's folder, and below it.",
		},
	],
	scope: [
		{
			name: "maxUrls",
			kind: "number",
			label: "Address limit",
			help: "Stop after this many pages, files and links.",
		},
		{
			name: "include",
			kind: "lines",
			label: "Only these addresses",
			help: "One on each line: a part of the address, such as /shop/, or a pattern, such as *.pdf.",
		},
		{
			name: "exclude",
			kind: "lines",
			label: "Leave out these addresses",
			help: "One on each line, such as /calendar/ or */logout*.",
		},
		{
			name: "sameDomain",
			kind: "switch",
			label: "Include subdomains",
			help: "For example.com, shop.example.com then belongs to the site too.",
		},
		{
			name: "spanHosts",
			kind: "switch",
			mode: "mirror",
			label: "Follow links to other websites",
			help: "This can become very large. Pictures and styles from elsewhere are always saved.",
		},
		{
			name: "ignoreRobots",
			kind: "switch",
			label: "Ignore the site's robots.txt",
			help: "Open pages that the site asks crawlers to leave alone. Only for your own site.",
		},
	],
	links: [
		{
			name: "checkAnchors",
			kind: "switch",
			mode: "check",
			label: "Check links to a part of a page",
			help: "Such as a link to #prices: is that part still there?",
		},
		{
			name: "checkMailto",
			kind: "switch",
			mode: "check",
			label: "Check mail addresses",
			help: "Look up whether the part after the @ can get mail. No mail is sent.",
		},
	],
	copy: [
		{
			name: "convertLinks",
			kind: "switch",
			mode: "mirror",
			label: "Make the links work offline",
			help: "Links in the copy then lead to the saved pages.",
		},
		{
			name: "accept",
			kind: "extensions",
			mode: "mirror",
			label: "Only these file types",
			help: "Such as html, css, png. Files without an ending are always taken.",
		},
		{
			name: "reject",
			kind: "extensions",
			mode: "mirror",
			label: "Leave out these file types",
			help: "Such as zip, exe, mp4.",
		},
		{
			name: "maxFileBytes",
			kind: "size",
			mode: "mirror",
			label: "Largest file",
			help: "Leave out larger ones. Such as 500 KB or 50 MB.",
		},
		{
			name: "maxTotalBytes",
			kind: "size",
			mode: "mirror",
			label: "Most to save in all",
			help: "Stop when the copy is this large. Such as 500 MB or 20 GB.",
		},
		{
			name: "hostFolders",
			kind: "switch",
			mode: "mirror",
			label: "A folder for each website",
			help: "Keeps files from different websites apart.",
		},
		{
			name: "skipExisting",
			kind: "switch",
			mode: "mirror",
			label: "Keep files that are there already",
			help: "Don't download them again, and never replace one.",
		},
	],
	speed: [
		{
			name: "concurrency",
			kind: "number",
			label: "Pages at once",
			help: "More is faster, but harder on the site and on this computer.",
		},
		{
			name: "delayMs",
			kind: "seconds",
			label: "Seconds between requests",
			help: "The shortest time between two requests to one website.",
		},
		{
			name: "timeoutMs",
			kind: "seconds",
			label: "Seconds to wait for an answer",
			help: "After this, a link counts as broken.",
		},
		{
			name: "waitMs",
			kind: "seconds",
			label: "Extra seconds for each page",
			help: "For pages that load a part of their content late.",
		},
		{
			name: "blockMedia",
			kind: "switch",
			label: "Open pages without pictures and video",
			help: "Faster. Pictures are still checked or saved.",
		},
	],
	browser: [
		{
			name: "browser",
			kind: "browser",
			label: "Browser",
			help: "Pages are opened in this one, in a clean window of its own.",
		},
		{
			name: "hasWindow",
			kind: "switch",
			label: "Show the browser while it works",
			help: "To see what it sees, or to sign in by hand.",
		},
		{
			name: "lang",
			kind: "text",
			label: "Language",
			help: "What the browser asks sites for, such as en-US or fr.",
		},
		{
			name: "ignoreHttpsErrors",
			kind: "switch",
			label: "Accept wrong security certificates",
			help: "For test sites. Otherwise such pages count as broken.",
		},
	],
	login: [
		{
			name: "keepLogins",
			kind: "switch",
			label: "Stay signed in from one time to the next",
			help: "Show the browser, sign in once, and later checks and copies are signed in too.",
		},
		{
			name: "headers",
			kind: "headers",
			label: "Headers to send",
			help: "One on each line, such as X-Check: let-me-in. Only the site itself gets them.",
			isSecret: true,
		},
		{
			name: "cookies",
			kind: "cookies",
			label: "Cookies to send",
			help: "One on each line, such as session=abc123.",
			isSecret: true,
		},
		{
			name: "userAgent",
			kind: "text",
			label: "Browser name to send (user agent)",
			help: "Replaces what the browser calls itself. Leave it empty unless the site needs it.",
			isSecret: true,
		},
	],
};

/** The same in one list, in the form's order. */
export const SETTING_FIELDS: readonly SettingField[] = Object.entries(GROUPED_FIELDS).flatMap(([group, fields]) =>
	fields.map((field) => ({ ...field, group: group as SettingField["group"] })),
);

/**
 * Get the settings of one kind of job.
 * @param mode The kind
 * @return Its settings, in the form's order
 */
export function getFields(mode: JobMode): SettingField[] {
	return SETTING_FIELDS.filter((field) => field.mode === undefined || field.mode === mode);
}

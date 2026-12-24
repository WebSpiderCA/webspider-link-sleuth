import { describe, expect, it } from "vitest";

import { readFile } from "node:fs/promises";

import { HOSTILE_TEXTS, makeFindings, makeFullFindings, makeUrl, SITE } from "../../test/fixtures/sampleFindings";
import { buildCheckReport } from "./checkReport";
import { renderHtmlReport } from "./reportHtml";
import { REPORT_STYLES } from "./reportStyles";

/** WCAG 2.2's least contrast for text of normal size. */
const MIN_CONTRAST = 4.5;
/** Each text colour and the grounds it is used on. */
const COLOR_PAIRS: readonly [text: string, ground: string][] = [
	["text", "ground"],
	["text", "panel"],
	["muted", "ground"],
	["muted", "panel"],
	["accent", "ground"],
	["accent", "panel"],
	["bad", "panel"],
	["warn", "panel"],
	["good", "good-ground"],
	["bad", "bad-ground"],
	["warn", "warn-ground"],
	["info", "info-ground"],
];

/**
 * Write a report as HTML.
 * @param changes What is different from a check that found one good page
 * @return The whole file
 */
function render(changes: Parameters<typeof makeFindings>[0]): string {
	return [...renderHtmlReport(buildCheckReport(makeFindings(changes)))].join("");
}

/**
 * Get a colour's relative luminance, as WCAG defines it.
 * @param color The colour, such as "#0f172a"
 * @return From 0 for black to 1 for white
 */
function getLuminance(color: string): number {
	const [red, green, blue] = [1, 3, 5].map((start) => {
		const channel = parseInt(color.slice(start, start + 2), 16) / 255;
		return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

describe("renderHtmlReport", () => {
	it("leaves out the lists that are empty, but says that nothing is broken", () => {
		const html = render({});
		expect(html).toContain("No broken links found.");
		expect(html).not.toContain('id="list-blocked"');
		expect(html).not.toContain("This report is partial");
	});

	it("doesn't call a report with only a broken mail address free of broken links", () => {
		const html = render({ urls: [makeUrl("mailto:x", { kind: "mailto", status: "broken" })] });
		expect(html).not.toContain("No broken links found.");
	});

	it("says how many invalid addresses there were when only the first are kept", () => {
		const html = render({ invalidLinks: [{ raw: "http://a b/", from: SITE, text: "" }], invalidLinkCount: 1234 });
		expect(html).toMatch(/Invalid addresses <span class="count">1,234<\/span>/);
		expect(html).toContain("The first 1 are shown.");
	});

	it("shows only the first of many start addresses", () => {
		const html = render({ startUrls: Array.from({ length: 1005 }, (_item, i) => `https://s${i}.test/`) });
		expect(html).toContain(">https://s4.test/</a><br>and 1,000 more</p>");
	});

	it("lets no text end a script, a style or an attribute", () => {
		const attack = HOSTILE_TEXTS.join(" ");
		const findings = makeFindings({
			startUrls: [`${SITE}/${attack}`],
			urls: [makeUrl(`${SITE}/${attack}`, { title: attack })],
			startedAt: attack,
			ignoredSchemes: { [attack]: 1 },
		});
		const html = [...renderHtmlReport(buildCheckReport(findings))].join("");
		expect(html.match(/<script/g)).toHaveLength(2);
		expect(html.match(/<\/script/g)).toHaveLength(2);
		expect(html.match(/<\/style/g)).toHaveLength(1);
		expect(html).not.toMatch(/<img|<evil|<!--/);
	});

	it("allows its own script and styles by hash, and no others", () => {
		const policy = /Content-Security-Policy" content="([^"]*)"/.exec(render({}))?.[1];
		expect(policy).toMatch(
			/^default-src 'none'; script-src 'sha256-[^' ]+'; style-src 'sha256-[^' ]+'; img-src data:;/,
		);
		expect(policy).not.toContain("unsafe");
	});

	it("loads nothing", () => {
		const html = render({});
		expect(html).not.toMatch(/ src=|@import|url\(/);
	});

	it("draws the logo in assets/", async () => {
		const logo = await readFile(new URL("../../assets/mark-light.svg", import.meta.url), "utf8");
		const html = render({});
		const shapes = [...logo.matchAll(/ (?:d|transform|r|stroke-width)="[^"]*"/g)].map(([shape]) => shape);
		expect(shapes.length).toBeGreaterThan(8);
		for (const shape of shapes) expect(html).toContain(shape);
	});

	it("shows the settings for people", () => {
		const html = [...renderHtmlReport(buildCheckReport(makeFullFindings()))].join("");
		expect(html).toContain("<dt>depth</dt><dd>no limit</dd>");
		expect(html).toContain("<dt>include</dt><dd>none</dd>");
		expect(html).toContain("<dt>checkAnchors</dt><dd>yes</dd>");
		expect(html).toContain("<dd>tel: 3</dd>");
	});
});

describe("REPORT_STYLES", () => {
	it.each(["light", "dark"])("has readable colours in %s", (theme) => {
		const [light, dark] = REPORT_STYLES.split("prefers-color-scheme: dark");
		const colors = new Map(
			[...(theme === "dark" ? dark : light).matchAll(/--([\w-]+): (#[\da-f]{6})/g)].map(([, name, color]) => [
				name,
				color,
			]),
		);
		for (const [text, ground] of COLOR_PAIRS) {
			const [low, high] = [getLuminance(colors.get(text) ?? ""), getLuminance(colors.get(ground) ?? "")].sort(
				(a, b) => a - b,
			);
			expect((high + 0.05) / (low + 0.05), `${text} on ${ground}`).toBeGreaterThanOrEqual(MIN_CONTRAST);
		}
	});
});

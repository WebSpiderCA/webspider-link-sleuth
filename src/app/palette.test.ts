import { describe, expect, it } from "vitest";

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { REPORT_STYLES } from "../lib/reportStyles";

const DARK = "@media (prefers-color-scheme: dark)";
/** WCAG's least contrast for text, and for the edges of controls. */
const TEXT_CONTRAST = 4.5;
const EDGE_CONTRAST = 3;
/** Every text colour with the grounds it is used on. */
const TEXT_PAIRS = [
	...["text", "muted", "accent", "bad", "warn"].flatMap((name) => [
		[name, "ground"],
		[name, "panel"],
	]),
	...["good", "bad", "warn", "info"].map((name) => [name, `${name}-ground`]),
	["ground", "accent"],
	["ground", "info"],
];

/** Read a file of the page. */
function readSource(name: string): string {
	return readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
}

/** Get the colours of a style sheet's first `:root`. */
function getColours(css: string): Record<string, string> {
	const block = /:root\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
	return Object.fromEntries(
		[...block.matchAll(/--([\w-]+):\s*(#[\da-f]{6})/g)].map(([, name, colour]) => [name, colour]),
	);
}

/** Get how bright a colour is, as WCAG counts it. */
function getLuminance(colour: string): number {
	const [red, green, blue] = [1, 3, 5].map((i) => {
		const part = parseInt(colour.slice(i, i + 2), 16) / 255;
		return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** Get the contrast of two colours, from 1 to 21. */
function getContrast(a: string, b: string): number {
	const [dark, light] = [getLuminance(a), getLuminance(b)].sort((x, y) => x - y);
	return (light + 0.05) / (dark + 0.05);
}

const palette = readSource("palette.css");
const themes = { light: palette, dark: palette.slice(palette.indexOf(DARK)) };

describe("the palette", () => {
	it("is the same as in the reports", () => {
		const reportDark = REPORT_STYLES.slice(REPORT_STYLES.indexOf(DARK));
		expect(Object.keys(getColours(palette)).length).toBeGreaterThan(15);
		expect(getColours(themes.light)).toEqual(getColours(REPORT_STYLES));
		expect(getColours(themes.dark)).toEqual(getColours(reportDark));
	});

	it.each(["light", "dark"] as const)("can be read in the %s theme", (theme) => {
		const colours = getColours(themes[theme]);
		const weak = TEXT_PAIRS.filter(([text, ground]) => getContrast(colours[text], colours[ground]) < TEXT_CONTRAST);
		expect(weak).toEqual([]);
		expect(getContrast(colours.muted, colours.panel)).toBeGreaterThan(EDGE_CONTRAST);
	});

	it("is the only place with colours, and nothing comes from elsewhere", () => {
		const names = readdirSync(fileURLToPath(new URL(".", import.meta.url)));
		const sources = names.filter((name) => /\.(css|html|ts)$/.test(name) && !/^palette\.|\.test\.ts$/.test(name));
		for (const name of sources) {
			const source = readSource(name);
			expect([name, /#[\da-f]{6}\b|\brgba?\(|gradient\(/i.test(source)]).toEqual([name, false]);
			expect([name, /(?:src|href|url|import)[=( ]+["']?https?:/.test(source)]).toEqual([name, false]);
			expect([name, /innerHTML|insertAdjacentHTML|document\.write|DOMParser/.test(source)]).toEqual([name, false]);
		}
	});
});

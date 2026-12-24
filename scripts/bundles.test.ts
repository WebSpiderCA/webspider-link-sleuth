import type { Metafile } from "esbuild";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildBundles, PROJECT_ROOT } from "./bundles";

let folder: string;
let program: Metafile;
let page: Metafile;
let desktop: Metafile;

beforeAll(async () => {
	folder = mkdtempSync(join(tmpdir(), "webspider-build-"));
	[program, page, , desktop] = await buildBundles(folder);
});

afterAll(() => {
	rmSync(folder, { recursive: true, force: true });
});

/** Get the packages that a bundle needs beside it. */
function getPackages({ outputs }: Metafile): string[] {
	const imports = Object.values(outputs).flatMap((output) => output.imports.map(({ path }) => path));
	return [...new Set(imports.filter((path) => !builtinModules.includes(path.replace(/^node:/, ""))))].sort();
}

describe("buildBundles", () => {
	it("writes the program that package.json names, ready to run", () => {
		const { bin } = JSON.parse(readFileSync(join(PROJECT_ROOT, "package.json"), "utf8")) as {
			bin: { webspider: string };
		};

		expect(readFileSync(join(folder, bin.webspider), "utf8").startsWith("#!/usr/bin/env node\n")).toBe(true);
	});

	it("needs only packages that are installed with the program", () => {
		const { dependencies } = JSON.parse(readFileSync(join(PROJECT_ROOT, "package.json"), "utf8")) as {
			dependencies: Record<string, string>;
		};

		expect(getPackages(program)).toEqual(Object.keys(dependencies).sort());
	});

	it.each(["bin/webspider.js", "bin/desktop.js"])(
		"doesn't wrap functions in a helper, which no web page has: %s",
		(path) => {
			expect(readFileSync(join(folder, path), "utf8")).not.toContain("__name(");
		},
	);

	it("writes the desktop window's program that package.json names, which needs Electron besides", () => {
		const { main, dependencies } = JSON.parse(readFileSync(join(PROJECT_ROOT, "package.json"), "utf8")) as {
			main: string;
			dependencies: Record<string, string>;
		};

		expect(Object.keys(desktop.outputs).some((path) => path.endsWith(main))).toBe(true);
		expect(getPackages(desktop)).toEqual([...Object.keys(dependencies), "electron"].sort());
		// Only what the program is made of may import it: anywhere else, that import downloads it.
		const importers = Object.entries(desktop.inputs).filter(([, { imports }]) =>
			imports.some(({ path }) => path === "electron"),
		);
		expect(importers.map(([path]) => path)).toEqual(["electron/main.ts"]);
	});

	it("puts the app's page beside the program, with every file it names", () => {
		const html = readFileSync(join(folder, "bin/app/index.html"), "utf8");
		const names = [...html.matchAll(/(?:src|href)="\/([^"]+)"/g)].map(([, name]) => name);

		expect(names).toEqual(expect.arrayContaining(["app.css", "app.js"]));
		for (const name of names) expect(readFileSync(join(folder, "bin/app", name)).length).toBeGreaterThan(0);
		expect(readdirSync(join(folder, "bin/app/assets"))).toEqual(
			expect.arrayContaining(["favicon.ico", "icon-light.svg"]),
		);
	});

	it("makes the page's script one file that needs nothing else", () => {
		const outputs = Object.entries(page.outputs).filter(([path]) => path.endsWith("app.js"));

		expect(outputs.map(([, { imports }]) => imports)).toEqual([[]]);
		// A script like this has no names that other scripts on the page could see.
		expect(readFileSync(join(folder, "bin/app/app.js"), "utf8")).toMatch(/^"use strict";\n\(\(\) => \{/);
	});
});

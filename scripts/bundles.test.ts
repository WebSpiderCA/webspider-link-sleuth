import type { Metafile } from "esbuild";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildBundles, PROJECT_ROOT } from "./bundles";

let folder: string;
let program: Metafile;

beforeAll(async () => {
	folder = mkdtempSync(join(tmpdir(), "webspider-build-"));
	[program] = await buildBundles(folder);
});

afterAll(() => {
	rmSync(folder, { recursive: true, force: true });
});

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
		const imports = Object.values(program.outputs).flatMap((output) => output.imports.map(({ path }) => path));
		const packages = imports.filter((path) => !builtinModules.includes(path.replace(/^node:/, "")));

		expect([...new Set(packages)].sort()).toEqual(Object.keys(dependencies).sort());
	});

	it("doesn't wrap functions in a helper, which no web page has", () => {
		expect(readFileSync(join(folder, "bin/webspider.js"), "utf8")).not.toContain("__name(");
	});
});

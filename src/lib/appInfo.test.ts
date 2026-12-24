import { build } from "esbuild";
import { describe, expect, it } from "vitest";

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { APP_NAME, VERSION } from "./appInfo";

/** The repository's root, with a trailing slash: where package.json is, and where imports in test source start. */
const PROJECT_ROOT = fileURLToPath(new URL("../../", import.meta.url));
/** A module that prints the name and version as `<name>|<version>`. */
const PRINT_APP_INFO = `import { APP_NAME, VERSION } from "./src/lib/appInfo"; console.log(APP_NAME + "|" + VERSION);`;

/** `execFile` as a promise. It rejects when the program fails. */
const runFile = promisify(execFile);

/**
 * Run a module's source in a new Node process.
 * @param source ES module source to run from the project root
 * @param nodeArgs Extra Node flags, such as a loader
 * @return A promise that resolves to what the module printed, trimmed
 */
async function runModule(source: string, nodeArgs: string[] = []): Promise<string> {
	const { stdout } = await runFile(process.execPath, [...nodeArgs, "--input-type=module", "--eval", source], {
		cwd: PROJECT_ROOT,
	});
	return stdout.trim();
}

describe("appInfo", () => {
	it("gives the name and version in package.json", async () => {
		const packageJson = JSON.parse(await readFile(`${PROJECT_ROOT}package.json`, "utf8")) as Record<string, unknown>;

		expect(VERSION).toBe(packageJson.version);
		expect(APP_NAME).toBe(packageJson.productName);
	});

	it("gives the same values when run from source with tsx", async () => {
		expect(await runModule(PRINT_APP_INFO, ["--import", "tsx"])).toBe(`${APP_NAME}|${VERSION}`);
	});

	it("is built into an esbuild bundle, without the rest of package.json", async () => {
		const result = await build({
			stdin: { contents: PRINT_APP_INFO, resolveDir: PROJECT_ROOT },
			bundle: true,
			format: "esm",
			packages: "external",
			platform: "node",
			write: false,
		});
		const bundle = result.outputFiles[0].text;

		expect(bundle).not.toContain("devDependencies");
		expect(await runModule(bundle)).toBe(`${APP_NAME}|${VERSION}`);
	});
});

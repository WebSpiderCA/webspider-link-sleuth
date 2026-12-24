import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { findElectron, installElectron } from "./electronProgram";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "webspider-electron-"));
	// It isn't a module: the installer is one of the older kind, as Electron's own.
	writeFileSync(join(dir, "package.json"), '{ "version": "45.1.2" }');
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

/** Write what Electron's installer leaves. */
function addProgram(version: string): void {
	mkdirSync(join(dir, "dist"), { recursive: true });
	writeFileSync(join(dir, "dist/version"), version);
	writeFileSync(join(dir, "dist/electron.exe"), "");
	writeFileSync(join(dir, "path.txt"), "electron.exe");
}

describe("findElectron", () => {
	it("finds the program that the installer left", () => {
		addProgram("v45.1.2");
		expect(findElectron(dir)).toBe(join(dir, "dist/electron.exe"));
	});

	it("finds nothing before the download, after half of one, and after an update of the package", () => {
		expect(findElectron(dir)).toBeNull();
		addProgram("45.1.1");
		expect(findElectron(dir)).toBeNull();
		addProgram("45.1.2");
		rmSync(join(dir, "dist/electron.exe"));
		expect(findElectron(dir)).toBeNull();
	});
});

describe("installElectron", () => {
	it("runs the package's installer", async () => {
		const files = '{ version: "v45.1.2", "electron.exe": "" }';
		writeFileSync(
			join(dir, "install.js"),
			`const fs = require("fs"); const path = require("path"); const files = ${files};
fs.mkdirSync(path.join(__dirname, "dist"));
for (const name in files) fs.writeFileSync(path.join(__dirname, "dist", name), files[name]);
fs.writeFileSync(path.join(__dirname, "path.txt"), "electron.exe");`,
		);
		expect(await installElectron(dir)).toBe(join(dir, "dist/electron.exe"));
	});

	it("says what went wrong without a network, and what to do", async () => {
		const script = 'console.error("TypeError: fetch failed\\n    at node:internal"); process.exit(1);';
		writeFileSync(join(dir, "install.js"), script);
		await expect(installElectron(dir)).rejects.toThrow(
			/^Electron can't be downloaded: TypeError: fetch failed\. Check your internet connection, .+webspider\.js gui" opens/,
		);
	});

	it("doesn't take an installer's word for it", async () => {
		writeFileSync(join(dir, "install.js"), "");
		await expect(installElectron(dir)).rejects.toThrow("its installer left no program");
	});
});

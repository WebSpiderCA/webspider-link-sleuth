import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readSettingsFile } from "./settingsFile";

let folder: string;

beforeAll(() => {
	folder = mkdtempSync(join(tmpdir(), "webspider-settings-"));
});

afterAll(() => {
	rmSync(folder, { recursive: true, force: true });
});

/** Write a file and get its path. */
function write(content: string | Buffer): string {
	const path = join(folder, "settings.txt");
	writeFileSync(path, content);
	return path;
}

describe("readSettingsFile", () => {
	it("gives the lines without notes and empty ones", () => {
		expect(readSettingsFile(write("# Ours\r\nX-A: 1\n\n  X-B: #2  \n #x"))).toEqual(["X-A: 1", "X-B: #2"]);
	});

	it("reads what Windows PowerShell writes", () => {
		expect(readSettingsFile(write(Buffer.from("\ufeffa=é\r\n", "utf16le")))).toEqual(["a=é"]);
		expect(readSettingsFile(write("\ufeffa=é"))).toEqual(["a=é"]);
	});

	it("doesn't repeat a header or cookie that was given instead of a file", () => {
		for (const setting of [
			"X-Thing: s3cret",
			"X-Thing:s3cret/a",
			"X-Thing:/s3cret",
			"C:/x/a:/s3cret",
			"laravel=a/s3cret",
			"./laravel=s3cret",
			"a/b=s3cret",
		]) {
			expect(() => readSettingsFile(setting), setting).toThrow(
				"can't use the file with that name. There is no such file.",
			);
		}
		expect(() => readSettingsFile("C:/gone/a.txt")).toThrow('"C:/gone/a.txt"');
	});

	it("refuses a file that is missing, a folder, or empty", () => {
		expect(() => readSettingsFile(join(folder, "gone.txt"))).toThrow(
			/^can't use the file ".+"\. There is no such file\.$/,
		);
		expect(() => readSettingsFile(folder)).toThrow("It is a folder.");
		expect(() => readSettingsFile(write("# a=s3cret\n"))).toThrow(/There is nothing in it\.$/);
	});
});

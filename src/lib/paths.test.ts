import { describe, expect, it } from "vitest";

import { join, parse, resolve } from "node:path";

import { getRunFolderName, removeDrive, resolveInside } from "./paths";

describe("resolveInside", () => {
	const root = resolve("mirror-out");

	it("gives the full path of a file in the folder", () => {
		expect(resolveInside(root, "example.com/a b/index.html")).toBe(join(root, "example.com", "a b", "index.html"));
		expect(resolveInside(root, "/a.html")).toBe(join(root, "a.html"));
		expect(resolveInside(root, "a/../b")).toBe(join(root, "b"));
		expect(resolveInside(root, "..a/...")).toBe(join(root, "..a", "..."));
		expect(resolveInside(root, "")).toBe(root);
	});

	it("refuses a path that leaves the folder", () => {
		for (const relPath of ["..", "../a", "a/../../b", "../mirror-out-2/a", "a/../.."]) {
			expect(() => resolveInside(root, relPath), relPath).toThrow(/outside/);
		}
	});

	it.runIf(process.platform === "win32")("refuses Windows ways out of the folder", () => {
		for (const relPath of ["..\\a", "a/..\\..\\b", "C:\\Windows", "Z:/a", "\\\\server\\share", "\\a"]) {
			expect(() => resolveInside(root, relPath), relPath).toThrow(/outside/);
		}
	});

	it("works when the folder is a whole drive", () => {
		const drive = parse(root).root;
		expect(resolveInside(drive, "a/b.html")).toBe(join(drive, "a", "b.html"));
	});
});

describe("removeDrive", () => {
	it("removes only a drive", () => {
		expect(["C:\\a:b", "c:/a", "\\\\?\\C:\\a"].map(removeDrive)).toEqual(["\\a:b", "/a", "\\a"]);
		for (const path of ["C:a", "ab:/c", "/a:/b", "a", ""]) expect(removeDrive(path)).toBe(path);
	});
});

describe("getRunFolderName", () => {
	const now = new Date(2026, 0, 2, 3, 4, 5);

	it("names the mode, the host and the local time", () => {
		expect(getRunFolderName("check", new URL("https://example.com:8080/a"), now)).toBe(
			"check-example.com-20260102-030405",
		);
	});

	it("is a valid folder name for any host", () => {
		expect(getRunFolderName("mirror", new URL("http://[::1]/"), now)).toBe("mirror-___1_-20260102-030405");
		const longHost = `${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.example`;
		expect(getRunFolderName("mirror", new URL(`https://${longHost}/`), now).length).toBeLessThan(255);
	});
});

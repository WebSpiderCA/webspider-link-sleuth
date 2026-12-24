import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";

import { checkProfileDir } from "./browserProfile";

/** Above any process id Linux and macOS give out. */
const UNUSED_PROCESS_ID = 2 ** 22 + 1;

let folder: string;

beforeEach(() => {
	folder = mkdtempSync(join(tmpdir(), "webspider-test-"));
});

afterEach(() => {
	rmSync(folder, { recursive: true, force: true });
});

describe("checkProfileDir", () => {
	it("accepts a new folder and one that exists", () => {
		expect(() => checkProfileDir(join(folder, "new"))).not.toThrow();
		expect(() => checkProfileDir(folder)).not.toThrow();
	});

	it("refuses a file", () => {
		const file = join(folder, "profile.txt");
		writeFileSync(file, "");

		expect(() => checkProfileDir(file)).toThrow("is a file");
	});

	it("refuses a browser's own folder and what is in it, but not a folder beside it", () => {
		const defaultDir = join(folder, "User Data");
		mkdirSync(join(defaultDir, "Default"), { recursive: true });

		expect(() => checkProfileDir(defaultDir, [defaultDir])).toThrow("is the browser's own");
		expect(() => checkProfileDir(join(defaultDir, "Default"), [defaultDir])).toThrow("is the browser's own");
		expect(() => checkProfileDir(join(defaultDir, "New"), [defaultDir])).toThrow("is the browser's own");
		expect(() => checkProfileDir(join(folder, "User Data 2"), [defaultDir])).not.toThrow();
		expect(() => checkProfileDir(folder, [defaultDir])).not.toThrow();
	});

	it("follows a link into a browser's own folder", () => {
		const defaultDir = join(folder, "User Data");
		const link = join(folder, "link");
		mkdirSync(defaultDir);
		// A junction: Windows lets every user make one.
		symlinkSync(defaultDir, link, "junction");

		expect(() => checkProfileDir(link, [defaultDir])).toThrow("is the browser's own");
		expect(() => checkProfileDir(join(link, "New"), [defaultDir])).toThrow("is the browser's own");
	});

	it.skipIf(process.platform === "win32")("refuses a profile that a running browser holds", () => {
		symlinkSync(`${hostname()}-${process.pid}`, join(folder, "SingletonLock"));

		expect(() => checkProfileDir(folder)).toThrow("is open in a browser");
	});

	it.skipIf(process.platform === "win32")("accepts a profile that a crashed browser left behind", () => {
		symlinkSync(`${hostname()}-${UNUSED_PROCESS_ID}`, join(folder, "SingletonLock"));

		expect(() => checkProfileDir(folder)).not.toThrow();
	});

	it.runIf(process.platform === "win32")("doesn't call a profile open when its lock file can't be opened", () => {
		const lockFile = join(folder, "lockfile");
		writeFileSync(lockFile, "");
		chmodSync(lockFile, 0o444);

		expect(() => checkProfileDir(folder)).toThrow(/can't be used: EPERM/);
		chmodSync(lockFile, 0o666);
	});

	it("accepts a lock file that no browser holds", () => {
		writeFileSync(join(folder, "lockfile"), "");

		expect(() => checkProfileDir(folder)).not.toThrow();
	});
});

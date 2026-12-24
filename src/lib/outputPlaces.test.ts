import type { JobMode, OutputChoice } from "../types/app";

import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeFindings } from "../../test/fixtures/sampleFindings";
import { buildCheckReport } from "./checkReport";
import { getFolderKey, OutputPlaces } from "./outputPlaces";
import { renderJson } from "./reportJson";

/** What a check writes in `report.json`. */
const REPORT = [...renderJson(buildCheckReport(makeFindings({})))].join("");

let root: string;
let base: string;
let places: OutputPlaces;

beforeEach(() => {
	root = realpathSync.native(mkdtempSync(join(tmpdir(), "webspider-places-")));
	base = join(root, "out");
	places = new OutputPlaces(base);
	places.open();
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

/** Choose a folder, while jobs write in some others. */
function choose(choice: OutputChoice | undefined, mode: JobMode = "check", inUse: string[] = []): string {
	return places.chooseFolder({
		choice,
		mode,
		startUrl: new URL("https://site.test/a"),
		isInUse: (folder) => inUse.some((used) => getFolderKey(used) === getFolderKey(folder)),
		findJobFolder: (id) => (id === "1" ? join(base, "earlier") : null),
	});
}

describe("OutputPlaces", () => {
	it("makes its own folders, and offers only the first", () => {
		expect(readdirSync(base)).toEqual([".webspider-app"]);
		expect(existsSync(places.getJobsDir())).toBe(true);
		expect(places.getPlaces()).toEqual([{ id: "base", path: base }]);
	});

	it.skipIf(process.platform === "win32")("lets only the user look at the logins", () => {
		expect(statSync(join(base, ".webspider-app")).mode & 0o077).toBe(0);
	});

	it("says which folder can't be made", () => {
		writeFileSync(join(root, "file"), "");
		expect(() => new OutputPlaces(join(root, "file")).open()).toThrow("Can't make the folder");
	});

	it("gives each job a new folder when the request doesn't name one", () => {
		const first = choose(undefined);
		expect(first).toMatch(/check-site\.test-\d{8}-\d{6}$/);
		// Two jobs of the same second, which the prototype gave the same folder.
		const second = choose(undefined, "check", [first]);
		expect(second).not.toBe(first);
		mkdirSync(second);
		expect([first, second]).not.toContain(choose(undefined, "check", [first]));
		expect(existsSync(first)).toBe(false);
	});

	it("gives a folder by name in a place", () => {
		expect(choose({ place: "base", name: "my site é" })).toBe(join(base, "my site é"));
		mkdirSync(join(root, "picked"));
		const { id } = places.addPicked(join(root, "picked"));
		expect(choose({ place: id })).toBe(join(root, "picked"));
		expect(choose({ place: id, name: "a" })).toBe(join(root, "picked", "a"));
	});

	it.each([
		"..",
		".",
		"",
		"../x",
		"..\\x",
		"a/b",
		"a\\b",
		"/etc",
		"C:\\Windows",
		"C:x",
		".webspider-app",
		".hidden",
		"a.",
		"a ",
		" a",
		"NUL",
		"con.txt",
		"a:stream",
		"PROGRA~1",
		"a%2fb",
		"a\0b",
		"a\nb",
		"a\u202eb",
		"x".repeat(101),
	])("refuses the name %j", (name) => {
		expect(() => choose({ place: "base", name })).toThrow("can't be a folder's name");
	});

	it("says that a name is too long when it has few letters but many bytes", () => {
		// 300 bytes, which Linux refuses.
		expect(() => choose({ place: "base", name: "\u6f22".repeat(100) })).toThrow("too long for a folder");
	});

	it("refuses a place it doesn't know, a path as one, and the app's own folder itself", () => {
		for (const place of ["", "x", root, "constructor"]) {
			expect(() => choose({ place, name: "a" })).toThrow("isn't available any more");
		}
		expect(() => choose({ place: "base" })).toThrow("Give the folder a name");
	});

	it("refuses a folder that is a link to somewhere else, or a file", () => {
		mkdirSync(join(root, "elsewhere"));
		symlinkSync(join(root, "elsewhere"), join(base, "link"), "junction");
		writeFileSync(join(base, "file"), "");
		for (const name of ["link", "file"]) {
			expect(() => choose({ place: "base", name })).toThrow("a file or a link");
			expect(() => choose({ place: "base", name }, "mirror")).toThrow("a file or a link");
		}
	});

	it("doesn't put a report among the user's own files, or in a mirror", () => {
		const folder = join(base, "mine");
		mkdirSync(folder);
		writeFileSync(join(folder, "Thumbs.db"), "");
		expect(choose({ place: "base", name: "mine" })).toBe(folder);
		writeFileSync(join(folder, "sitemap.xml"), "mine");
		expect(() => choose({ place: "base", name: "mine" })).toThrow("has other files in it");
		// The mirror looks for itself.
		expect(choose({ place: "base", name: "mine" }, "mirror")).toBe(folder);
		// A file of the user's own can have this name too.
		for (const own of ["", "{}", '{"tool": "other"}', REPORT.replace('"check"', '"mirror"')]) {
			writeFileSync(join(folder, "report.json"), own);
			expect(() => choose({ place: "base", name: "mine" })).toThrow("has other files in it");
		}
	});

	it("gives an earlier check's folder, with what the user has put there since, but not when it is also a mirror's", () => {
		const folder = join(base, "earlier");
		mkdirSync(folder);
		writeFileSync(join(folder, "report.json"), REPORT);
		writeFileSync(join(folder, "notes.txt"), "mine");
		expect(choose({ place: "base", name: "earlier" })).toBe(folder);
		expect(choose({ job: "1" })).toBe(folder);
		writeFileSync(join(folder, "mirror.json"), "{}");
		expect(() => choose({ place: "base", name: "earlier" })).toThrow("has other files in it");
	});

	it("knows a mirror's list by another letter case", ({ skip }) => {
		const folder = join(base, "earlier");
		mkdirSync(folder);
		writeFileSync(join(folder, "report.json"), REPORT);
		writeFileSync(join(folder, "Mirror.json"), "{}");
		skip(!existsSync(join(folder, "mirror.json")), "this disk tells letter case apart");
		expect(() => choose({ place: "base", name: "earlier" })).toThrow("has other files in it");
	});

	it("doesn't take a folder called report.json for a report", () => {
		mkdirSync(join(base, "odd", "report.json"), { recursive: true });
		expect(() => choose({ place: "base", name: "odd" })).toThrow("has other files in it");
	});

	// Root may read everything, and Windows has no such modes.
	it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("says that it can't look into a folder", () => {
		const folder = join(base, "locked");
		mkdirSync(folder, { mode: 0o000 });
		try {
			expect(() => choose({ place: "base", name: "locked" })).toThrow("can't be used");
		} finally {
			chmodSync(folder, 0o700);
		}
	});

	it("gives the folder of an earlier job, and no folder for one that isn't there", () => {
		expect(choose({ job: "1" })).toBe(join(base, "earlier"));
		expect(() => choose({ job: "2" })).toThrow("no such job");
	});

	it("doesn't give a folder that a job is writing in", () => {
		expect(() => choose({ place: "base", name: "a" }, "mirror", [join(base, "a")])).toThrow("Another job");
		expect(() => choose({ job: "1" }, "check", [join(base, "earlier")])).toThrow("Another job");
	});

	it("adds the folder a user picked once, wherever it really is, and nothing that isn't a folder", () => {
		const folder = join(root, "picked");
		mkdirSync(folder);
		symlinkSync(folder, join(root, "link"), "junction");
		const place = places.addPicked(folder);
		expect(places.addPicked(join(root, "link"))).toEqual(place);
		expect(places.addPicked(base).id).toBe("base");
		expect(places.getPlaces()).toHaveLength(2);
		writeFileSync(join(root, "file"), "");
		expect(() => places.addPicked(join(root, "file"))).toThrow("it isn't a folder");
		expect(() => places.addPicked(join(root, "nothing"))).toThrow("can't be used");
	});

	it("forgets the oldest picked folder, never its own", () => {
		const ids = Array.from({ length: 21 }, (_item, i) => {
			mkdirSync(join(root, `p${i}`));
			return places.addPicked(join(root, `p${i}`)).id;
		});
		expect(places.getPlaces().map(({ id }) => id)).toEqual(["base", ...ids.slice(1)]);
	});
});

describe("getFolderKey", () => {
	it("knows a folder by another letter case where the system does", () => {
		for (const platform of ["win32", "darwin"] as const) {
			expect(getFolderKey("/out/A", platform)).toBe(getFolderKey("/out/a", platform));
		}
		expect(getFolderKey("/out/A", "linux")).not.toBe(getFolderKey("/out/a", "linux"));
	});
});

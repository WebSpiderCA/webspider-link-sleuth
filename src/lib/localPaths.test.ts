import type { SavedFile } from "../types/mirror";

import { resolve, sep } from "node:path";

import { describe, expect, it } from "vitest";

import { getNameKey } from "./fileNames";
import { assignLocalPaths, getRelativeAddress } from "./localPaths";
import { resolveInside } from "./paths";
import { getUrlKey } from "./url";

const HTML = "text/html";
const HOST = "https://example.com";
/** A code at the end of a name. */
const CODE = "[\\da-f]{8}";

/** Name one file on its own. */
function getPath(path: string, contentType = HTML): string {
	return [...assignLocalPaths([makeFile(path, contentType)]).values()][0];
}

/** Make a file of the example site, or of another one when the address is a full one. */
function makeFile(path: string, contentType = HTML): SavedFile {
	return { key: getUrlKey(new URL(path, HOST)), contentType };
}

/** Name pages of the example site, and list the paths in the order of the pages. */
function getPaths(paths: readonly string[], options?: Parameters<typeof assignLocalPaths>[1]): string[] {
	const files = paths.map((path) => makeFile(path));
	const named = assignLocalPaths(files, options);
	return files.map(({ key }) => named.get(key)!);
}

describe("assignLocalPaths", () => {
	it.each([
		["/", "example.com/index.html"],
		["/docs/", "example.com/docs/index.html"],
		["/about", "example.com/about.html"],
		["/a/b.html", "example.com/a/b.html"],
		["/page.php", "example.com/page.php.html"],
		["/caf%C3%A9/men%C3%BC", "example.com/café/menü.html"],
		["https://example.com//a//b", "example.com/a/b.html"],
		["http://localhost:8080/x", "localhost_8080/x.html"],
		["http://[::1]:81/x", "[__1]_81/x.html"],
	])("names a page after its address: %s", (address, path) => {
		expect(getPath(address)).toBe(path);
	});

	it("names a file by its type", () => {
		expect(getPath("/style", "text/css")).toBe("example.com/style.css");
		expect(getPath("/css/", "text/css")).toBe("example.com/css/index.css");
	});

	it("gives each query a file of its own, with the ending last", () => {
		const [first, second, plain] = getPaths(["/list.html?page=1", "/list.html?page=2", "/list.html"]);

		expect(first).toMatch(new RegExp(`^example\\.com/list__q-${CODE}\\.html$`));
		expect(second).not.toBe(first);
		expect(plain).toBe("example.com/list.html");
	});

	it("leaves out the hosts when asked", () => {
		expect(getPaths(["/", "https://other.test/", "/a/b"], { hasHostFolders: false })).toEqual([
			"index.html",
			expect.stringMatching(new RegExp(`^index-${CODE}\\.html$`)),
			"a/b.html",
		]);
	});

	it.each([
		["letter case", "/About", "/about"],
		["Unicode form", "/caf%C3%A9", "/cafe%CC%81"],
		["with and without an ending", "/about", "/about.html"],
		["a folder and its index", "/docs/", "/docs/index.html"],
		["http and https", "http://example.com/a", "https://example.com/a"],
		["characters that can't be used", "/a%3Ab", "/a%3Fb"],
		["encoded letters", "/~a", "/%7Ea"],
		["an encoded slash", "/a%2fb", "/a_b"],
	])("keeps two addresses apart that would share a file: %s", (_why, first, second) => {
		const paths = getPaths([first, second]);

		expect(getNameKey(paths[0])).not.toBe(getNameKey(paths[1]));
		// One keeps its plain name.
		expect(paths.filter((path) => new RegExp(`-${CODE}\\.html$`).test(path))).toHaveLength(1);
	});

	it("renames a file that wants the name of a folder", () => {
		const paths = getPaths(["/a.html", "/A.HTML/b", "/a.html/c/"]);

		expect(paths[0]).toMatch(new RegExp(`^example\\.com/a-${CODE}\\.html$`));
		expect(paths.slice(1)).toEqual(["example.com/A.HTML/b.html", "example.com/a.html/c/index.html"]);
	});

	it("gives the same names in whatever order the files are listed", () => {
		const files = ["/a", "/A", "/a.html", "/a/", "/a/index.html", "/a.html/b", "/a?x", "/%61"].map((path) =>
			makeFile(path),
		);
		const names = assignLocalPaths(files);

		expect(new Set(names.values()).size).toBe(files.length);
		expect(assignLocalPaths([...files].reverse())).toEqual(names);
		expect(assignLocalPaths([...files.slice(3), ...files.slice(0, 3)])).toEqual(names);
	});

	it("counts on when even the name with the code is taken", () => {
		const [, renamed] = getPaths(["/a", "/a.html"]);
		const taken = `/${renamed.split("/")[1]}`;
		// "/a-<code>.html" sorts before "/a.html", so it gets that name first.
		expect(getPaths(["/a", "/a.html", taken])).toEqual([
			"example.com/a.html",
			renamed.replace(".html", "-2.html"),
			renamed,
		]);
	});

	it("counts a key once", () => {
		expect(assignLocalPaths([makeFile("/a"), makeFile("/a", "text/css")])).toEqual(
			new Map([[`${HOST}/a`, "example.com/a.html"]]),
		);
	});

	it("keeps the tool's own files free", () => {
		const options = { hasHostFolders: false, reservedNames: ["mirror.json"] };
		const files = [makeFile("/Mirror.json", "application/json"), makeFile("/mirror", "application/json")];

		expect([...assignLocalPaths(files, options).values()].sort()).toEqual([
			"_Mirror.json",
			expect.stringMatching(new RegExp(`^_mirror-${CODE}\\.json$`)),
		]);
		expect(getPaths(["/mirror.json/a"], options)).toEqual(["_mirror.json/a.html"]);
	});

	it("makes a long name or path short enough", () => {
		const long = "a".repeat(300);
		const deep = "/folder-name".repeat(40);
		const paths = getPaths([
			`/${long}1`,
			`/${long}2`,
			`${deep}/x`,
			`${deep}/y/x`,
			`https://${"b.".repeat(100)}test${deep}`,
		]);

		expect(new Set(paths).size).toBe(paths.length);
		expect(paths[2]).toMatch(new RegExp(`^example\\.com/_long/x-${CODE}\\.html$`));
		for (const path of paths) expect(path.length).toBeLessThanOrEqual(190);
	});

	it("gives any address a name that is safe on every system, and no two the same", () => {
		const parts = [
			..."..%2f ..%5c %2e%2e%2f C:%5C %00 con NUL.txt a. a%20 a%20. A ~ LONGNA~1 %E9 e%CC%81 %C3%A9".split(" "),
			"%ff%fe",
			"a%3Cb",
			"%EF%BC%8F",
			"x".repeat(140),
			"%F0%9F%98%80".repeat(40),
		];
		const files = parts.flatMap((first) => [
			...parts.map((second) => makeFile(`/${first}/${second}`)),
			makeFile(`/${first}`, "text/plain"),
			makeFile(`/${first}/`),
			makeFile(`/x${first}?${first}`, "application/octet-stream"),
		]);
		const keys = new Set(files.map(({ key }) => key));
		const paths = [...assignLocalPaths(files).values()];
		const root = resolve("output");

		expect(paths.length).toBe(keys.size);
		expect(paths.length).toBeGreaterThan(300);
		const fileKeys = new Set(paths.map(getNameKey));
		expect(fileKeys.size).toBe(paths.length);
		for (const path of paths) {
			expect(resolveInside(root, path)).toBe([root, ...path.split("/")].join(sep));
			expect(Buffer.byteLength(path)).toBeLessThanOrEqual(190);
			const names = path.split("/");
			for (const [index, name] of names.entries()) {
				expect(name).toMatch(/^[^<>:"/\\|?*\x00-\x1f\x7f]*[^<>:"/\\|?*\x00-\x1f\x7f. ]$/);
				expect(name).not.toMatch(/^(?:con|prn|aux|nul|com\d|lpt\d) *(?:\.|$)/i);
				expect(Buffer.byteLength(name)).toBeLessThanOrEqual(110);
				// No folder has the name of a file.
				if (index) expect(fileKeys).not.toContain(getNameKey(names.slice(0, index).join("/")));
			}
		}
	});
});

describe("getRelativeAddress", () => {
	it.each([
		["h/index.html", "h/a.css", "a.css"],
		["h/index.html", "h/css/a.css", "css/a.css"],
		["h/a/b/c.html", "h/x.png", "../../x.png"],
		["h/a.html", "g/x.png", "../g/x.png"],
		["h/a/b.html", "h/a/b.html", "b.html"],
		["index.html", "a.html", "a.html"],
	])("leads from %s to %s", (from, to, address) => {
		expect(getRelativeAddress(from, to)).toBe(address);
	});

	it("encodes what means something in an address, an attribute or a list", () => {
		const address = getRelativeAddress("h/a.html", "h/it's 100%, a#b?c&d;é.html");

		expect(address).toBe("it%27s%20100%25%2C%20a%23b%3Fc%26d%3B%C3%A9.html");
		expect(new URL(address, "file:///h/").pathname).toBe(`/h/${address}`);
	});
});

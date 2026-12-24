import { describe, expect, it } from "vitest";

import { splitEnding } from "./fileEndings";

describe("splitEnding", () => {
	it.each([
		["a.html", "text/html", "a", "html"],
		["a.HTM", "Text/HTML; charset=utf-8", "a", "HTM"],
		["photo.JPEG", "image/jpeg", "photo", "JPEG"],
		["a.b.css", "text/css", "a.b", "css"],
		["app.mjs", "application/javascript", "app", "mjs"],
	])("keeps an ending that suits the type: %s as %s", (name, type, stem, ending) => {
		expect(splitEnding(name, type)).toEqual({ stem, ending });
	});

	it.each([
		["about", "text/html", "about", "html"],
		["page.php", "text/html", "page.php", "html"],
		["v1.2", "text/html", "v1.2", "html"],
		["photo.jpg", "image/webp", "photo.jpg", "webp"],
		["style.php", "text/css", "style.php", "css"],
		["page.html", "image/png", "page.html", "png"],
		["font", "font/woff2", "font", "woff2"],
	])("adds one that suits the type: %s as %s", (name, type, stem, ending) => {
		expect(splitEnding(name, type)).toEqual({ stem, ending });
	});

	it.each([
		["setup.exe", "application/octet-stream", "setup", "exe"],
		["app.js", "text/plain", "app", "js"],
		["report.docx", "application/zip", "report", "docx"],
		["photo.jpg", "", "photo", "jpg"],
		["app.webmanifest", "application/octet-stream", "app", "webmanifest"],
	])("trusts the address when the type says nothing: %s as '%s'", (name, type, stem, ending) => {
		expect(splitEnding(name, type)).toEqual({ stem, ending });
	});

	it.each([
		["readme", "text/plain", "txt"],
		["download", "application/zip", "zip"],
		["data", "", "bin"],
		["data", "x/y", "bin"],
		[".htaccess", "text/plain", "txt"],
		["v1 (final).a b", "x/y", "bin"],
	])("gives a file without an ending one: %s as '%s'", (name, type, ending) => {
		expect(splitEnding(name, type)).toEqual({ stem: name, ending });
	});

	it.each([
		["source.html", "text/plain", "txt"],
		["x.svg", "application/octet-stream", "bin"],
		["x.shtml", "", "bin"],
		["x.scf", "application/octet-stream", "bin"],
		["x.lnk", "text/plain", "txt"],
	])("doesn't let a file open as something the site didn't send: %s as '%s'", (name, type, ending) => {
		expect(splitEnding(name, type)).toEqual({ stem: name, ending });
	});
});

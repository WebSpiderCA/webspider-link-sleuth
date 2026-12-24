import type { RewriteContext } from "../types/mirror";

import { describe, expect, it } from "vitest";

import { rewriteCss } from "./cssRewriter";

const CONTEXT: RewriteContext = {
	url: "https://example.com/css/main.css",
	localPath: "example.com/css/main.css",
	savedPaths: new Map([
		["https://example.com/css/main.css", "example.com/css/main.css"],
		["https://example.com/css/print.css", "example.com/css/print.css"],
		["https://example.com/img/a(1).png", "example.com/img/a(1).png"],
	]),
};

describe("rewriteCss", () => {
	it("leads to saved files, and to the site for the others", () => {
		const css =
			"@import 'print.css'; a { background: url(/img/a\\(1\\).png), url(../b.png), url(data:x) } /* url(c) */";

		expect(rewriteCss(css, CONTEXT)).toEqual({
			text: `@import 'print.css'; a { background: url("../img/a(1).png"), url("https://example.com/b.png"), url(data:x) } /* url(c) */`,
			linkCount: 2,
		});
	});

	it("says it is UTF-8", () => {
		expect(rewriteCss('@charset "windows-1251";a{}', CONTEXT)).toEqual({
			text: '@charset "utf-8";a{}',
			linkCount: 0,
		});
	});
});

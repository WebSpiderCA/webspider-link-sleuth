import { describe, expect, it } from "vitest";

import { findRefreshLink } from "./metaRefresh";

describe("findRefreshLink", () => {
	it.each([
		["0;url=/next", "/next"],
		["5; URL=/next", "/next"],
		["  5 , url = /next  ", "/next"],
		["1.5;url=/next", "/next"],
		[".5;url=/next", "/next"],
		// "url=" may be left out.
		["0; /next", "/next"],
		["0 /next", "/next"],
		["0;urls/next", "urls/next"],
	])("finds the address in %j", (content, url) => {
		expect(findRefreshLink(content)?.url).toBe(url);
	});

	it("keeps semicolons, spaces and quotes that belong to the address", () => {
		expect(findRefreshLink("0;url=/a;b c.html?q='x'")?.url).toBe("/a;b c.html?q='x'");
	});

	it("reads an address in quotes up to the closing quote", () => {
		expect(findRefreshLink(`0;url="/a'b" rest`)?.url).toBe("/a'b");
		expect(findRefreshLink("0;url='/next'")?.url).toBe("/next");
		expect(findRefreshLink("0;url='/next")?.url).toBe("/next");
	});

	it.each(["5", "", "0;", "0;url=", "0;url=''", "url=/next", "soon;url=/next", "0x;url=/next"])(
		"finds nothing in %j",
		(content) => {
			expect(findRefreshLink(content)).toBeNull();
		},
	);

	it("says where the address is", () => {
		const content = "0; url= ' /next ' rest";
		const link = findRefreshLink(content);

		expect(link && content.slice(link.start, link.end)).toBe("/next");
	});
});

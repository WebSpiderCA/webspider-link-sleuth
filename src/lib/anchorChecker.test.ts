import { describe, expect, it } from "vitest";

import { AnchorChecker } from "./anchorChecker";

const FROM = "https://site.test/";
const PAGE = "https://site.test/page";

/** Find which links from the home page to a page with these ids are broken. */
function findBroken(ids: string[], ...hashes: string[]): string[] {
	const checker = new AnchorChecker();
	for (const hash of hashes) checker.addLink(FROM, new URL(hash, PAGE), "Text");
	checker.addPage(PAGE, new Set(ids));
	return checker.getBroken().map(({ fragment }) => fragment);
}

describe("AnchorChecker", () => {
	it("finds a link to a part that isn't there", () => {
		const checker = new AnchorChecker();
		checker.addPage(PAGE, new Set(["team"]));
		checker.addLink(FROM, new URL("#team", PAGE), "Team");
		checker.addLink(FROM, new URL("#nobody", PAGE), "Nobody");

		expect(checker.getBroken()).toEqual([{ from: FROM, to: PAGE, fragment: "nobody", text: "Nobody" }]);
	});

	it("follows the HTML standard: nothing, the top, and percent-encoding", () => {
		expect(findBroken(["a b", "é", "x%20y"], "", "#", "#top", "#TOP", "#a%20b", "#%C3%A9", "#é", "#x%20y")).toEqual([]);
		expect(findBroken([], "#Top%20", "#:~:text=word", "#a:~:text=word")).toEqual(["Top ", "a"]);
		expect(findBroken(["Team"], "#team")).toEqual(["team"]);
	});

	it("doesn't take a page's own id for a missing one because of its case or its spaces", () => {
		expect(findBroken(["a\nb"], "#a%0Ab", "#a")).toEqual(["a"]);
	});

	it("leaves the routes of single-page apps alone", () => {
		expect(findBroken([], "#/about", "#!about", "#!/x")).toEqual([]);
	});

	it("says nothing about a page that wasn't read", () => {
		const checker = new AnchorChecker();
		checker.addLink(FROM, new URL("#x", PAGE), "X");

		expect(checker.getBroken()).toEqual([]);
	});

	it("looks where an address leads", () => {
		const checker = new AnchorChecker();
		const old = "https://site.test/old";
		checker.addRedirect(old, PAGE);
		checker.addPage(PAGE, new Set(["team"]));
		checker.addLink(FROM, new URL("#team", old), "Team");
		checker.addLink(FROM, new URL("#gone", old), "Gone");

		expect(checker.getBroken()).toEqual([{ from: FROM, to: old, fragment: "gone", text: "Gone" }]);
	});

	it("reports a link once for each page it is on, however it is written", () => {
		const checker = new AnchorChecker();
		checker.addPage(PAGE, new Set());
		checker.addLink(FROM, new URL("#é", PAGE), "First");
		checker.addLink(FROM, new URL("#%C3%A9", PAGE), "Second");
		checker.addLink(FROM, new URL("#%c3%a9", PAGE), "Third");
		checker.addLink(PAGE, new URL("#é", PAGE), "Here");

		expect(checker.getBroken().map(({ from, text }) => [from, text])).toEqual([
			[FROM, "First"],
			[PAGE, "Here"],
		]);
	});
});

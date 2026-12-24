import type { AddressUse } from "./mirrorRules";

import { describe, expect, it } from "vitest";

import { parseCrawlScope } from "./crawlScope";
import { MirrorRules } from "./mirrorRules";

const START = "https://site.test/guide/start.html";

type RuleOptions = ConstructorParameters<typeof MirrorRules>[1];
type Check = (url: string, use: AddressUse) => string | null;

/** Make rules for a mirror that starts at START. */
function makeRules(options: Partial<RuleOptions> = {}, exclude: string[] = []): { rules: MirrorRules; check: Check } {
	const scope = parseCrawlScope({ startUrls: [START], include: [], exclude, sameDomain: false });
	const rules = new MirrorRules(scope, { noParent: false, spanHosts: false, accept: [], reject: [], ...options });
	const check: Check = (url, use) => rules.getSkipReason(new URL(url), use);
	return { rules, check };
}

describe("MirrorRules", () => {
	it("takes files a page uses from anywhere, but only links to the site itself", () => {
		const { check } = makeRules();
		expect(check("https://cdn.test/font.woff2", "used")).toBeNull();
		expect(check("https://other.test/setup.exe", "linked")).toBe("external");
		expect(check("https://site.test/setup.exe", "linked")).toBeNull();
	});

	it("follows links to other sites with --span-hosts", () => {
		expect(makeRules({ spanHosts: true }).check("https://other.test/", "linked")).toBeNull();
	});

	it("holds the filters for pages and files", () => {
		const { check } = makeRules({}, ["*/private/*"]);
		expect(check("https://site.test/private/a", "linked")).toBe("excluded");
		expect(check("https://cdn.test/private/a.png", "used")).toBe("excluded");
	});

	it("leaves out extensions, however they are written, but not addresses without one", () => {
		const reject = makeRules({ reject: [".ZIP", " exe "] });
		expect(reject.check("https://site.test/a.zip", "linked")).toBe("file-type");
		expect(reject.check("https://site.test/a.EXE", "used")).toBe("file-type");
		expect(reject.check("https://site.test/a.png", "used")).toBeNull();
		const accept = makeRules({ accept: ["html", "css"] });
		expect(accept.check("https://site.test/a.png", "used")).toBe("file-type");
		expect(accept.check("https://site.test/a.css", "used")).toBeNull();
		expect(accept.check("https://site.test/a", "linked")).toBeNull();
	});

	it("keeps links to the start folder with --no-parent, but not what pages use", () => {
		const { check } = makeRules({ noParent: true });
		expect(check("https://site.test/guide/2/a.html", "linked")).toBeNull();
		expect(check("https://site.test/other.html", "linked")).toBe("no-parent");
		expect(check("https://site.test/css/main.css", "used")).toBeNull();
	});

	it("always takes a start address", () => {
		expect(makeRules({ reject: ["html"] }, ["*"]).check(START, "linked")).toBeNull();
	});

	it("keeps to the start folder on the host with www. too", () => {
		const { rules, check } = makeRules({ noParent: true });
		expect(check("https://www.site.test/guide/a.html", "linked")).toBe("external");
		expect(rules.followStart(new URL(START), new URL("https://www.site.test/guide/start.html"))).toBe(true);
		expect(check("https://www.site.test/guide/a.html", "linked")).toBeNull();
		expect(check("https://www.site.test/other.html", "linked")).toBe("no-parent");
	});

	it("doesn't follow a start address to another site, unless other sites are taken", () => {
		const elsewhere = new URL("https://elsewhere.test/");
		expect(makeRules().rules.followStart(new URL(START), elsewhere)).toBe(false);
		expect(makeRules({ spanHosts: true }).rules.followStart(new URL(START), elsewhere)).toBe(true);
	});
});

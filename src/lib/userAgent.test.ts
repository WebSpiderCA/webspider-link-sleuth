import { describe, expect, it } from "vitest";

import { VERSION } from "./appInfo";
import { buildUserAgent } from "./userAgent";

describe("buildUserAgent", () => {
	it("is desktop Chrome's, with our name and version after it", () => {
		expect(buildUserAgent("158.0.8127.108", "win32")).toBe(
			"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) " +
				`Chrome/158.0.0.0 Safari/537.36 WebSpiderLinkSleuth/${VERSION}`,
		);
	});

	it("names the system it runs on", () => {
		expect(buildUserAgent("158.0.1.2", "darwin")).toContain("(Macintosh; Intel Mac OS X 10_15_7)");
		expect(buildUserAgent("158.0.1.2", "linux")).toContain("(X11; Linux x86_64)");
	});

	it("contains the name robots.txt rules use for us", () => {
		expect(buildUserAgent("158.0.1.2").toLowerCase()).toContain("webspider");
	});
});

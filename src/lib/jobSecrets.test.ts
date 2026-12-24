import { describe, expect, it } from "vitest";

import { createSecretHider } from "./jobSecrets";

const OPTIONS = {
	startUrls: ["https://name:p%40ssword@site.test/", "https://site.test/other"],
	userAgent: "let-me-in/1.0",
	headers: { "x-check": "key-123", "x-long": "key-123-more" },
	cookies: [{ name: "visit", value: "cookie-value" }],
};

describe("createSecretHider", () => {
	it("hides every secret value, whatever it is called", () => {
		const hide = createSecretHider(OPTIONS);
		expect(hide("x-check got key-123, x-long key-123-more")).toBe("x-check got <SECRET>, x-long <SECRET>");
		expect(hide("p%40ssword p@ssword cookie-value let-me-in/1.0")).toBe("<SECRET> <SECRET> <SECRET> <SECRET>");
		expect(hide("https://site.test/other visit")).toBe("https://site.test/other visit");
	});

	it("leaves texts alone when there is nothing to hide, or it is too short to look for", () => {
		const hide = createSecretHider({ startUrls: ["https://site.test/"], headers: { a: "1", b: "" }, cookies: [] });
		expect(hide("1 page, 11 links")).toBe("1 page, 11 links");
	});
});

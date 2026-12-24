import type { MailResolver, MailResult } from "./mailChecker";

import { describe, expect, it, vi } from "vitest";

import { MailChecker } from "./mailChecker";

/** Make a failed lookup. */
function fail(code: string): Promise<never> {
	return Promise.reject(Object.assign(new Error(`queryMx ${code}`), { code }));
}

/** Make a resolver in which no domain has anything, but for these methods. */
function makeResolver(changes: Partial<MailResolver>): MailResolver {
	return {
		resolveMx: vi.fn(() => fail("ENODATA")),
		resolve4: vi.fn(() => fail("ENODATA")),
		resolve6: vi.fn(() => fail("ENODATA")),
		...changes,
	};
}

/** Check a mail link. */
function check(address: string, resolver?: MailResolver, timeoutMs = 1000): Promise<MailResult> {
	return new MailChecker({ resolver, timeoutMs }).check(new URL(address));
}

describe("MailChecker without lookups", () => {
	it.each([
		"mailto:someone@example.com",
		"mailto:some.one+tag@mail.example.com?subject=Hello%20there",
		"mailto:a@example.com,b@example.com",
		"mailto:a%40example.com",
		"mailto:%22some%20one%22@example.com",
		"mailto:o'neil@example.com",
		"mailto:someone@b%C3%BCcher.example",
		"mailto:?to=someone@example.com&cc=a+b@example.com",
		"mailto:?subject=Look%20at%20this",
		"MAILTO:someone@example.com",
	])("accepts %s", async (address) => {
		expect(await check(address)).toEqual({ status: "ok", error: null });
	});

	it.each([
		["mailto:someone", "someone"],
		["mailto://someone@example.com", "//"],
		["mailto://someone@example.com?subject=Hello", "//"],
		["mailto:someone@", "someone@"],
		["mailto:@example.com", "@example.com"],
		["mailto:someone@localhost", "someone@localhost"],
		["mailto:some%20one@example.com", "some one@example.com"],
		["mailto:a@example.com,b", "b"],
		["mailto:a@example.com;b@example.com", "a@example.com;b@example.com"],
		["mailto:a@example..com", "a@example..com"],
		["mailto:a@example.com?bcc=b", "b"],
		["mailto:100%@", "100%@"],
		[`mailto:${"a".repeat(65)}@example.com`, "aaa"],
	])("refuses %s", async (address, shown) => {
		const { status, error } = await check(address);

		expect(status).toBe("broken");
		expect(error).toContain(shown);
	});

	it("refuses a link without any address or text", async () => {
		expect(await check("mailto:")).toEqual({ status: "broken", error: "There is no mail address" });
	});
});

describe("MailChecker with lookups", () => {
	it("names the mail servers, the preferred one first", async () => {
		const records = [
			{ priority: 20, exchange: "b.test" },
			{ priority: 10, exchange: "a.test" },
		];
		const resolver = makeResolver({ resolveMx: async () => records });

		expect(await check("mailto:a@site.test", resolver)).toEqual({
			status: "ok",
			error: null,
			mx: ["10 a.test", "20 b.test"],
		});
	});

	it.each(["resolve4", "resolve6"] as const)(
		"accepts a domain without mail servers but with an address: %s",
		async (method) => {
			expect(await check("mailto:a@site.test", makeResolver({ [method]: async () => ["::1"] }))).toEqual({
				status: "ok",
				error: null,
			});
		},
	);

	it.each<[string, Partial<MailResolver>, string]>([
		["isn't there", { resolveMx: () => fail("ENOTFOUND") }, "There is no domain site.test"],
		["has neither", {}, "site.test has no mail server"],
		[
			"says it takes no mail",
			{ resolveMx: async () => [{ priority: 0, exchange: "" }] },
			"site.test doesn't take mail",
		],
	])("reports a domain that %s", async (_name, changes, error) => {
		expect(await check("mailto:a@site.test", makeResolver(changes))).toEqual({ status: "broken", error });
	});

	it.each<[string, () => Promise<never>, string]>([
		["fails", () => fail("ESERVFAIL"), "ESERVFAIL"],
		["never ends", () => new Promise(() => {}), "No answer in time"],
	])("doesn't blame the address when a lookup %s", async (_name, resolveMx, reason) => {
		const { status, error } = await check("mailto:a@site.test", makeResolver({ resolveMx }), 10);

		expect(status).toBe("unchecked");
		expect(error).toMatch(new RegExp(`^The mail server of site.test couldn't be looked up: .*${reason}`));
	});

	it("looks up each domain once, and tells the worst of several", async () => {
		const resolveMx = vi.fn((domain: string) =>
			domain === "good.test" ? Promise.resolve([{ priority: 1, exchange: "mx.test" }]) : fail("ENOTFOUND"),
		);
		const checker = new MailChecker({ resolver: makeResolver({ resolveMx }) });
		await checker.check(new URL("mailto:a@good.test"));

		expect(await checker.check(new URL("mailto:b@GOOD.test,c@bad.test"))).toEqual({
			status: "broken",
			error: "There is no domain bad.test",
			mx: ["1 mx.test"],
		});
		expect(resolveMx.mock.calls).toEqual([["good.test"], ["bad.test"]]);
	});

	it("rejects when the crawl is cancelled", async () => {
		const controller = new AbortController();
		const resolver = makeResolver({ resolveMx: () => new Promise(() => {}) });
		const checking = new MailChecker({ resolver, signal: controller.signal }).check(new URL("mailto:a@site.test"));
		controller.abort(new Error("stopped"));

		await expect(checking).rejects.toThrow("stopped");
	});
});

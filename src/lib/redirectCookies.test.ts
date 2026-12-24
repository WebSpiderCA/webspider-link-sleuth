import { describe, expect, it } from "vitest";

import { parseSetCookies, updateCookies } from "./redirectCookies";

const PAGE = "https://www.site.test/shop/start";

/** Get the `Cookie` header for an address, after another one set cookies. */
function getCookies(setCookie: string, to: string, { from = PAGE, before = {} } = {}): string {
	const cookies = new Map<string, string>(Object.entries(before));
	updateCookies(cookies, parseSetCookies(setCookie, new URL(from)), new URL(to));
	return [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
}

describe("the cookies set on the way", () => {
	it("go on with the browser's own, the latest value first", () => {
		const before = { mine: "1", a: "old" };

		expect(getCookies("a=1; Path=/\na=b=2; path=/; HttpOnly", PAGE, { before })).toBe("mine=1; a=b=2");
		expect(getCookies("", PAGE, { before })).toBe("mine=1; a=old");
		expect(getCookies("nothing\n=x\nempty=", PAGE)).toBe("empty=");
	});

	it.each([
		["a=1; Path=/", "https://www.site.test/", true],
		["a=1; Path=/", "https://sub.www.site.test/", false],
		["a=1; Path=/; Domain=www.site.test", "https://sub.www.site.test/", true],
		["a=1; Path=/; Domain=.SITE.test", "https://shop.site.test/", true],
		["a=1; Path=/; Domain=.SITE.test", "https://othersite.test/", false],
		["a=1; Path=/; Domain=other.test", "https://www.site.test/", false],
		["a=1; Path=/; Domain=other.test", "https://other.test/", false],
		["a=1; Path=/; Domain=ite.test", "https://www.site.test/", false],
		["a=1; Path=/; Domain=test", "https://www.site.test/", false],
	])("%j goes to %s: %s", (setCookie, to, isSent) => {
		expect(getCookies(setCookie, to)).toBe(isSent ? "a=1" : "");
	});

	it.each([
		["a=1; Path=/shop", "/shop", true],
		["a=1; Path=/shop", "/shop/cart", true],
		["a=1; Path=/shop/", "/shop/cart", true],
		["a=1; Path=/shop", "/shopping", false],
		["a=1; Path=/admin", "/shop/cart", false],
		["a=1", "/shop/cart", true],
		["a=1", "/", false],
		["a=1; Path=shop", "/shop/cart", true],
	])("%j goes to the path %s: %s", (setCookie, path, isSent) => {
		expect(getCookies(setCookie, `https://www.site.test${path}`)).toBe(isSent ? "a=1" : "");
	});

	it("takes no part of an IP address for a domain", () => {
		const from = "http://127.0.0.1/";

		expect(getCookies("a=1; Domain=127.0.0.1", from, { from })).toBe("a=1");
		expect(getCookies("a=1; Domain=0.0.1", from, { from })).toBe("");
	});

	it("keeps Secure cookies to https, and to this computer", () => {
		const secure = "a=1; Path=/; Secure";

		expect(getCookies(secure, "https://www.site.test/")).toBe("a=1");
		expect(getCookies(secure, "http://www.site.test/")).toBe("");
		expect(getCookies(secure, "https://www.site.test/", { from: "http://www.site.test/" })).toBe("");
		for (const local of ["localhost", "app.localhost", "127.0.0.1", "127.0.0.2", "[::1]"]) {
			expect(getCookies(secure, `http://${local}/`, { from: `http://${local}/` })).toBe("a=1");
		}
		for (const other of ["128.0.0.1", "127.site.test", "localhost.test"]) {
			expect(getCookies(secure, `http://${other}/`, { from: `http://${other}/` })).toBe("");
		}
	});

	it.each([
		["a=; Path=/; Max-Age=0", ""],
		["a=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT", ""],
		["a=; Path=/; Expires=Thu, 01-Jan-1970 00:00:00 GMT", ""],
		["a=2; Path=/; Max-Age=60; Expires=Thu, 01 Jan 1970 00:00:00 GMT", "a=2"],
		["a=2; Path=/; Max-Age=soon; Expires=Thu, 01 Jan 2970 00:00:00 GMT", "a=2"],
		["a=2; Path=/; Expires=never", "a=2"],
		["a=; Path=/admin; Max-Age=0", "a=1"],
	])("a cookie that the browser has is, after %j: %j", (setCookie, expected) => {
		expect(getCookies(setCookie, PAGE, { before: { a: "1" } })).toBe(expected);
	});
});

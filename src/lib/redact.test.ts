import { describe, expect, it } from "vitest";

import { redactText, redactValue } from "./redact";

/** More than the slowest computer needs for a linear search, and far less than a quadratic one. */
const MAX_REDACT_MS = 2_000;

describe("redactText", () => {
	it("hides the user name and password in an address", () => {
		const addresses: [string, string][] = [
			["https://user:pass@example.com/a", "https://<SECRET>@example.com/a"],
			["at http://user@example.com:8080/, then", "at http://<SECRET>@example.com:8080/, then"],
			["https://us%40er:p:a@s's@example.com/", "https://<SECRET>@example.com/"],
			["https:\\\\user:pass@example.com", "https:\\\\<SECRET>@example.com"],
			["https:/user:pass@example.com", "https:/<SECRET>@example.com"],
			["ftp://a:b@c/ and ws://d:e@f/", "ftp://<SECRET>@c/ and ws://<SECRET>@f/"],
		];
		for (const [text, redacted] of addresses) expect(redactText(text)).toBe(redacted);
	});

	it("hides the value of a secret header, to the end of its line", () => {
		const text = "accept: */*\nAuthorization: Basic dTpw\r\ncookie: sid=1; theme=dark\nX-Api-Key:abc\nage: 5";
		expect(redactText(text)).toBe(
			"accept: */*\nAuthorization: <SECRET>\r\ncookie: <SECRET>\nX-Api-Key:<SECRET>\nage: 5",
		);
		expect(redactText("got Set-Cookie: a=b, c")).toBe("got Set-Cookie: <SECRET>");
		expect(redactText('{"accessToken":"abc"}')).toBe('{"accessToken":<SECRET>');
	});

	it("hides query parameters and settings named like a secret", () => {
		expect(redactText("https://example.com/?a=1&access_token=abc==&b=2#c")).toBe(
			"https://example.com/?a=1&access_token=<SECRET>&b=2#c",
		);
		expect(redactText("key='a b' PHPSESSID=x; password=\"p q\" sig=1")).toBe(
			"key=<SECRET> PHPSESSID=<SECRET>; password=<SECRET> sig=<SECRET>",
		);
		expect(redactText("next=token=abc")).toBe("next=token=<SECRET>");
	});

	it("hides a token that stands on its own", () => {
		expect(redactText("sent Bearer abcdefghijklmnop.qrs-tuv")).toBe("sent Bearer <SECRET>");
		expect(redactText("needs basic authentication here")).toBe("needs basic authentication here");
	});

	it("leaves other text alone", () => {
		const texts = [
			"[ok] 200 https://example.com/a?id=5&monkey=1&author=me",
			"https://auth.example.com:8443/login and http://auth:8080/x",
			"mail me@example.com about the token",
			"https://example.com/@user/post",
			"Timeout 30000ms exceeded: net::ERR_INVALID_AUTH_CREDENTIALS",
		];
		for (const text of texts) expect(redactText(text)).toBe(text);
	});

	it("changes nothing the second time", () => {
		const redacted = redactText("https://a:b@example.com/?token=x&y=1 cookie: z");
		expect(redactText(redacted)).toBe(redacted);
	});

	it("isn't slow on crafted text", () => {
		const startedAt = performance.now();
		for (const part of ["a", "a-", "http:", "://", "token=", "cookie", "key ", "bearer ", "=", '"', "https://a"]) {
			redactText(part.repeat(200_000));
		}
		expect(performance.now() - startedAt).toBeLessThan(MAX_REDACT_MS);
	});
});

describe("redactValue", () => {
	it("hides every value under a secret name, and keeps the names", () => {
		expect(
			redactValue({
				headers: { Authorization: "Basic dTpw", "X-Site": "secret-door" },
				cookies: ["sid=abc", "theme=dark"],
				apiKey: 12345,
				proxy: { password: "p" },
			}),
		).toEqual({
			headers: { Authorization: "<SECRET>", "X-Site": "<SECRET>" },
			cookies: ["<SECRET>", "<SECRET>"],
			apiKey: "<SECRET>",
			proxy: { password: "<SECRET>" },
		});
	});

	it("shows that a secret isn't set", () => {
		const unset = { password: "", token: null, cookies: [], headers: {}, hasCookies: false };
		expect(redactValue(unset)).toEqual(unset);
	});

	it("hides secrets inside other texts, and keeps the rest", () => {
		const config = { urls: ["https://u:p@example.com/"], depth: 3, headed: true, keyboard: "us", author: "me" };
		expect(redactValue(config)).toEqual({ ...config, urls: ["https://<SECRET>@example.com/"] });
	});

	it("leaves the original as it was", () => {
		const config = { cookies: ["a=b"] };
		redactValue(config);
		expect(config).toEqual({ cookies: ["a=b"] });
	});
});

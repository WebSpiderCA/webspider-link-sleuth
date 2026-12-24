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
			["src=//user:pass@example.com/a", "src=//<SECRET>@example.com/a"],
			["\\\\user:pass@example.com", "\\\\<SECRET>@example.com"],
			["smb://user:pass@example.com", "smb://<SECRET>@example.com"],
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

	it("hides the rest of the line after a secret name with a space after its equals sign", () => {
		const texts: [string, string][] = [
			["password = hunter2", "password = <SECRET>"],
			["token\t=\t'abc'\nage = 5", "token\t=\t<SECRET>\nage = 5"],
			['"api_key" = "a b" c', '"api_key" = <SECRET>'],
			["password= correct horse battery", "password= <SECRET>"],
			["https://example.com/?token= abc", "https://example.com/?token= <SECRET>"],
			["token =abc def", "token =<SECRET> def"],
			["keyboard = us", "keyboard = us"],
		];
		for (const [text, redacted] of texts) expect(redactText(text)).toBe(redacted);
	});

	it("hides a token that stands on its own", () => {
		expect(redactText("sent Bearer abcdefghijklmnop.qrs-tuv")).toBe("sent Bearer <SECRET>");
		for (const login of ["user:pass", "admin:admin", "root:toor", "test:test", "u:p", "a:"]) {
			expect(redactText(`sent Basic ${btoa(login)}, then`), login).toBe("sent Basic <SECRET>, then");
		}
		expect(redactText("Authorization=Bearer abcdefgh next")).toBe("Authorization=<SECRET> next");
		expect(redactText("auth=basic dTpw&a=1")).toBe("auth=<SECRET>&a=1");
	});

	it("doesn't take the word after basic or bearer for a token", () => {
		for (const text of ["needs basic authentication here", "Basic Auth, BASIC AUTH", "a Bearer Token."]) {
			expect(redactText(text)).toBe(text);
		}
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
		const redacted = redactText("//a:b@example.com/?token=x&y=1 Basic dTpw auth=Basic dTpw key = z");
		expect(redacted).toBe("//<SECRET>@example.com/?token=<SECRET>&y=1 Basic <SECRET> auth=<SECRET> key = <SECRET>");
		expect(redactText(redacted)).toBe(redacted);
	});

	it("isn't slow on crafted text", () => {
		const startedAt = performance.now();
		const parts = ["a", "a-", "http:", "://", "token=", "cookie", "key ", "bearer ", "=", '"', "https://a", "/", "//a"];
		for (const part of [...parts, "key = ", "auth=basic "]) redactText(part.repeat(200_000));
		for (const start of ["key", "auth=basic", "basic"]) redactText(start + " ".repeat(200_000));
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

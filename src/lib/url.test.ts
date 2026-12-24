import { describe, expect, it } from "vitest";

import {
	decodeFragment,
	decodePercent,
	getSafeHref,
	getUrlExtension,
	getUrlKey,
	hasFragmentTarget,
	isAssetUrl,
	isSameSite,
	isUnderStartFolder,
	parseHttpUrl,
} from "./url";

/** Parse several addresses. */
function toUrls(...addresses: string[]): URL[] {
	return addresses.map((address) => new URL(address));
}

/** Get the page key of an address written as text. */
function keyOf(address: string): string {
	return getUrlKey(new URL(address));
}

describe("parseHttpUrl", () => {
	it("resolves a relative address against its base", () => {
		expect(parseHttpUrl("../b.html?x=1#y", "https://example.com/a/c/d.html")?.href).toBe(
			"https://example.com/a/b.html?x=1#y",
		);
		expect(parseHttpUrl("//cdn.example.com/a.js", new URL("https://example.com/"))?.href).toBe(
			"https://cdn.example.com/a.js",
		);
	});

	it("ignores white space around the address, as browsers do", () => {
		expect(parseHttpUrl(" \n https://example.com/a \t")?.href).toBe("https://example.com/a");
	});

	it("gives null for other schemes, even with a web base", () => {
		for (const raw of ["mailto:a@example.com", "javascript:alert(1)", "data:text/plain,x", "file:///a", "tel:1"]) {
			expect(parseHttpUrl(raw, "https://example.com/"), raw).toBeNull();
		}
	});

	it("gives null for an invalid address", () => {
		for (const raw of ["", "example.com", "http://", "https://exa mple.com/", "http://a:99999/"]) {
			expect(parseHttpUrl(raw), raw).toBeNull();
		}
	});
});

describe("getUrlKey", () => {
	it("is the same for addresses of one page", () => {
		const groups = [
			["https://example.com/a", "https://example.com/a#top", "https://example.com/a#", "https://example.com/a?"],
			["https://example.com/", "https://example.com", "HTTPS://EXAMPLE.com:443/", "https://example.com/x/.."],
			["https://example.com/caf%C3%A9", "https://example.com/café"],
			["https://xn--caf-dma.example/", "https://café.example/"],
			["https://example.com/a?b=1", "https://user:pass@example.com/a?b=1", "https://user@example.com/a?b=1#c"],
		];
		for (const group of groups) {
			expect(new Set(group.map(keyOf)), group[0]).toEqual(new Set([group[0]]));
		}
	});

	it("differs for addresses a server may answer differently", () => {
		const addresses = [
			"https://example.com/a",
			"http://example.com/a",
			"https://example.com:8443/a",
			"https://www.example.com/a",
			"https://example.com/a/",
			"https://example.com/A",
			"https://example.com/~a",
			"https://example.com/%7Ea",
			"https://example.com/a%2fb",
			"https://example.com/a%2Fb",
			"https://example.com/a?x=1&y=2",
			"https://example.com/a?y=2&x=1",
		];
		expect(new Set(addresses.map(keyOf)).size).toBe(addresses.length);
	});

	it("leaves the address it is given as it was", () => {
		const url = new URL("https://user:pass@example.com/a?#b");
		getUrlKey(url);
		expect(url.href).toBe("https://user:pass@example.com/a?#b");
	});
});

describe("isSameSite", () => {
	const startUrls = toUrls("https://example.com/start", "http://127.0.0.1:8080/");

	it("compares host names, not schemes and ports", () => {
		for (const url of toUrls("http://EXAMPLE.com:8080/a", "https://127.0.0.1/")) {
			expect(isSameSite(url, startUrls, false), url.href).toBe(true);
		}
		for (const url of toUrls("https://example.org/", "https://docs.example.com/", "http://127.0.0.2:8080/")) {
			expect(isSameSite(url, startUrls, false), url.href).toBe(false);
		}
	});

	it("counts hosts below a start host only when asked", () => {
		expect(isSameSite(new URL("https://a.docs.example.com/"), startUrls, true)).toBe(true);
	});

	it("never counts a host above, or one that only ends the same", () => {
		expect(isSameSite(new URL("https://notexample.com/"), startUrls, true)).toBe(false);
		expect(isSameSite(new URL("https://example.com/"), toUrls("https://www.example.com/"), true)).toBe(false);
	});
});

describe("isUnderStartFolder", () => {
	it("allows the start address's folder and those below it", () => {
		const startUrls = toUrls("https://example.com/guide/intro.html");
		for (const path of ["/guide/", "/guide/intro.html", "/guide/a/b"]) {
			expect(isUnderStartFolder(new URL(path, startUrls[0]), startUrls), path).toBe(true);
		}
		for (const path of ["/", "/guide", "/guidebook/", "/other/guide/", "/guide/../secret"]) {
			expect(isUnderStartFolder(new URL(path, startUrls[0]), startUrls), path).toBe(false);
		}
	});

	it("doesn't let one site's start folder open up another site", () => {
		const startUrls = toUrls("https://a.example/guide/", "https://b.example/");
		expect(isUnderStartFolder(new URL("https://a.example/secret"), startUrls)).toBe(false);
		expect(isUnderStartFolder(new URL("https://b.example/anything"), startUrls)).toBe(true);
	});

	it("allows the folder of any start address on the host", () => {
		const startUrls = toUrls("https://a.example/one/", "https://a.example/two/");
		expect(isUnderStartFolder(new URL("https://a.example/two/x"), startUrls)).toBe(true);
		expect(isUnderStartFolder(new URL("https://a.example/three/x"), startUrls)).toBe(false);
	});

	it("doesn't limit a host with no start address", () => {
		expect(isUnderStartFolder(new URL("https://cdn.example/x"), toUrls("https://a.example/guide/"))).toBe(true);
	});
});

describe("getUrlExtension and isAssetUrl", () => {
	it("gives the extension of the last name in lower case", () => {
		const extensions: [string, string][] = [
			["/a/photo.JPG?size=1.png#x.gif", "jpg"],
			["/archive.tar.gz", "gz"],
			["/a.b/page", ""],
			["/a.b/", ""],
			["/.htaccess", ""],
			["/ends-with-dot.", ""],
			["/", ""],
		];
		for (const [path, extension] of extensions) {
			expect(getUrlExtension(new URL(path, "https://example.com")), path).toBe(extension);
		}
	});

	it("tells files from pages", () => {
		for (const path of ["/a.css", "/a.PDF", "/fonts/a.woff2", "/a.mp4?x"]) {
			expect(isAssetUrl(new URL(path, "https://example.com")), path).toBe(true);
		}
		for (const path of ["/", "/about", "/a.html", "/a.php?file=a.pdf", "/v1.2", "/example.com"]) {
			expect(isAssetUrl(new URL(path, "https://example.com")), path).toBe(false);
		}
	});
});

describe("decodeFragment", () => {
	it("decodes percent-encoded text", () => {
		expect(decodeFragment(new URL("https://example.com/#caf%C3%A9%20au%20lait"))).toBe("café au lait");
		expect(decodeFragment(new URL("https://example.com/#é"))).toBe("é");
		expect(decodeFragment(new URL("https://example.com/"))).toBe("");
	});

	it("decodes what it can when a part is badly encoded", () => {
		expect(decodeFragment(new URL("https://example.com/#100%-a%20b-%zz-%E9-%4"))).toBe("100%-a b-%zz-\ufffd-%4");
	});

	it("keeps a byte order mark, as the HTML standard and Chrome do", () => {
		expect(decodeFragment(new URL("https://example.com/#%EF%BB%BFteam"))).toBe("\ufeffteam");
	});

	it("leaves out a link to some text", () => {
		expect(decodeFragment(new URL("https://example.com/#intro:~:text=hello"))).toBe("intro");
	});
});

describe("hasFragmentTarget", () => {
	const targets = new Set(["team", "a%20b", "c d", "café"]);

	it("finds an id as written or decoded", () => {
		for (const fragment of ["#team", "#a%20b", "#c%20d", "#c d", "#café", "#caf%C3%A9"]) {
			expect(hasFragmentTarget(new URL(fragment, "https://example.com"), targets), fragment).toBe(true);
		}
	});

	it("accepts fragments that need no id", () => {
		for (const fragment of ["", "#", "#top", "#TOP", "#:~:text=hello", "#team:~:text=hello"]) {
			expect(hasFragmentTarget(new URL(fragment, "https://example.com"), targets), fragment).toBe(true);
		}
	});

	it("reports a fragment that leads nowhere", () => {
		for (const fragment of ["#Team", "#missing", "#missing:~:text=hello"]) {
			expect(hasFragmentTarget(new URL(fragment, "https://example.com"), targets), fragment).toBe(false);
		}
	});
});

describe("getSafeHref", () => {
	it("keeps web and mail addresses, without user name and password", () => {
		expect(getSafeHref("https://user:pass@example.com/a?b#c")).toBe("https://example.com/a?b#c");
		expect(getSafeHref("mailto:a@example.com?subject=Hi")).toBe("mailto:a@example.com?subject=Hi");
	});

	it("gives null for addresses that could run code, however they are written", () => {
		for (const raw of ["javascript:alert(1)", " JaVa\nScript:alert(1)", "data:text/html,x", "vbscript:x", "/a", ""]) {
			expect(getSafeHref(raw), raw).toBeNull();
		}
	});
});

describe("decodePercent", () => {
	it("decodes UTF-8, and leaves what isn't an escape", () => {
		expect(decodePercent("caf%C3%A9%2F100%")).toBe("café/100%");
	});

	it("never throws: wrong bytes become U+FFFD", () => {
		expect(decodePercent("%E9a%")).toBe("\ufffda%");
	});
});

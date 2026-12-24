import type { SavedFile } from "../../src/types/mirror";
import type { BrowserSession } from "../../src/types/browser";
import type { FixtureSite } from "../fixtures/fixtureSite";

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { decodeText, encodeText } from "../../src/lib/charset";
import { rewriteCss } from "../../src/lib/cssRewriter";
import { rewriteHtml } from "../../src/lib/htmlRewriter";
import { assignLocalPaths } from "../../src/lib/localPaths";
import { resolveInside } from "../../src/lib/paths";
import { startFixtureSite } from "../fixtures/fixtureSite";
import { startTestBrowser } from "../fixtures/testBrowser";

/** Where the saved site says it comes from. Nothing asks it: the pages are opened from disk. */
const SITE = "https://site.test";
/** A drawing 40 pixels wide: enough to see that it was shown. */
const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40"/></svg>';
/** A right hash of nothing here: Chrome refuses a file from disk with any. */
const INTEGRITY = "sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=";

/** The site: what each address answers, one byte for each character. */
const SITE_FILES: Readonly<Record<string, { type: string; body: string }>> = {
	"/": {
		type: "text/html",
		body: `<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.0 Transitional//EN"><html><head>
			<meta http-equiv="Content-Type" content="text/html; charset=windows-1251">
			<meta http-equiv="Content-Security-Policy" content="default-src 'self'">
			<base href="/docs/">
			<title>\xc3\xeb\xe0\xe2\xed\xe0\xff</title>
			<link rel="stylesheet" href="../css/main" integrity="${INTEGRITY}" crossorigin="anonymous">
			<style>#inline { background: url(../img/a,b.svg) }</style></head>
			<body><p id="styled">styled</p><p id="inline" style="width: 9px">inline</p>
			<img id="list" srcset="../img/a,b.svg 1x, ../img/a,b.svg?2 2x" crossorigin>
			<select><option><img id="odd" src="../img/a,b.svg"></select>
			<iframe id="frame" src="../CON?x=1&amp;y=2"></iframe>
			<iframe id="inner" srcdoc="<img src='../img/a,b.svg'>"></iframe>
			<a id="next" href="Page#end">next</a> <a id="other" href="page#end">other</a> <a id="home" href="#top">home</a>
			<a id="self" href="/#styled">self</a> <a id="online" href="../none">online</a>
			<form id="search"><input name="q"></form><svg><image href="../img/a,b.svg" crossorigin /></svg>
			<script src="../app.js" integrity="${INTEGRITY}"></script></body></html>`,
	},
	"/docs/": { type: "text/html; charset=utf-8", body: "<title>Docs</title>" },
	"/docs/Page": { type: "text/html; charset=utf-8", body: "<title>Upper \xc3\xa9</title><p id=end>" },
	"/docs/page": { type: "text/html; charset=utf-8", body: "<title>Lower</title><p id=end>" },
	"/CON?x=1&y=2": { type: "text/html", body: "<title>Device</title>" },
	"/css/main": { type: "text/css", body: '@charset "utf-8"; @import "more.css"; #styled { color: rgb(1, 2, 3) }' },
	"/css/more.css": { type: "text/css", body: "#styled { background: url(../img/a%2Cb.svg); width: 77px }" },
	"/img/a,b.svg": { type: "image/svg+xml", body: PICTURE },
	"/img/a%2Cb.svg": { type: "image/svg+xml", body: PICTURE },
	"/img/a,b.svg?2": { type: "image/svg+xml", body: PICTURE },
	"/app.js": { type: "text/javascript", body: 'document.body.dataset.said = "\xc4\xe0";' },
};

let folder: string;
let session: BrowserSession;
let site: FixtureSite;

beforeAll(async () => {
	folder = await mkdtemp(join(tmpdir(), "webspider-mirror-"));
	session = await startTestBrowser();
	site = await startFixtureSite();
});

afterAll(async () => {
	await session?.close();
	await site?.close();
	if (folder) await rm(folder, { recursive: true, force: true });
});

/**
 * Save the site as S1-10 will: name the files, rewrite the text ones, and write them to disk.
 * @return A promise that resolves to the path of each file, by its address on the site
 */
async function saveSite(): Promise<Map<string, string>> {
	const files: SavedFile[] = Object.entries(SITE_FILES).map(([path, { type }]) => ({
		key: SITE + path,
		contentType: type,
	}));
	const savedPaths = assignLocalPaths(files);
	const fullPaths = new Map<string, string>();
	for (const [path, { type, body }] of Object.entries(SITE_FILES)) {
		const url = SITE + path;
		const context = { url, localPath: savedPaths.get(url)!, savedPaths };
		let bytes: Uint8Array = Buffer.from(body, "latin1");
		if (type.startsWith("text/html")) {
			const { text } = decodeText(bytes, { kind: "html", contentType: type });
			bytes = encodeText(rewriteHtml(text, context).text);
		} else if (type === "text/css") {
			const { text } = decodeText(bytes, { kind: "css", contentType: type });
			bytes = encodeText(rewriteCss(text, context).text);
		} else if (type === "text/javascript") {
			bytes = encodeText(decodeText(bytes, { kind: "other", contentType: type, fallbackCharset: "windows-1251" }).text);
		}
		const fullPath = resolveInside(folder, context.localPath);
		await mkdir(dirname(fullPath), { recursive: true });
		await writeFile(fullPath, bytes);
		fullPaths.set(path, fullPath);
	}
	return fullPaths;
}

describe("a rewritten site", () => {
	it("works in Chrome from disk with the network off", async () => {
		const paths = await saveSite();
		const page = await session.context.newPage();
		const problems: string[] = [];
		page.on("console", (message) => problems.push(message.text()));
		page.on("requestfailed", (request) => problems.push(`failed: ${request.url()}`));
		await session.context.setOffline(true);
		try {
			const homeUrl = pathToFileURL(paths.get("/")!).href;
			await page.goto(homeUrl);

			const shown = await page.evaluate(() => {
				const getWidth = (id: string): number => (document.getElementById(id) as HTMLImageElement).naturalWidth;
				const getFrame = (id: string): Document => (document.getElementById(id) as HTMLIFrameElement).contentDocument!;
				const styled = getComputedStyle(document.getElementById("styled")!);
				return {
					charset: document.characterSet,
					mode: document.compatMode,
					title: document.title,
					said: document.body.dataset.said,
					color: styled.color,
					width: styled.width,
					pictures: [getWidth("list"), getWidth("odd"), getFrame("inner").images[0].naturalWidth],
					form: document.forms[0].action,
					links: Object.fromEntries([...document.links].map(({ id, href }) => [id, href])),
				};
			});

			expect(problems).toEqual([]);
			expect(shown).toEqual({
				charset: "UTF-8",
				// The old doctype still means quirks mode.
				mode: "BackCompat",
				title: "Главная",
				said: "Да",
				color: "rgb(1, 2, 3)",
				width: "77px",
				pictures: [40, 40, 40],
				form: `${SITE}/`,
				links: {
					next: `${pathToFileURL(paths.get("/docs/Page")!).href}#end`,
					other: `${pathToFileURL(paths.get("/docs/page")!).href}#end`,
					home: `${pathToFileURL(paths.get("/docs/")!).href}#top`,
					self: `${homeUrl}#styled`,
					online: `${SITE}/none`,
				},
			});
			expect(await page.frames()[1].title()).toBe("Device");

			await page.click("#next");
			await page.waitForURL("**#end");
			expect(await page.title()).toBe("Upper é");
		} finally {
			// The other tests use the same browser.
			await session.context.setOffline(false);
			await page.close();
		}
	});
});

describe("decodeText", () => {
	it("picks the character set Chrome picks", async () => {
		const filler = "x".repeat(1100);
		const pages: readonly [type: string, html: string][] = [
			["text/html", "<p>"],
			["text/html; charset=koi8-r", "<meta charset=latin1>"],
			['text/html; charset="koi8-r"', "<p>"],
			["text/html; charset=nonsense", "<meta charset=windows-1251>"],
			['text/html; charset=" koi8-r "', "<p>"],
			['text/html; charset="koi8-r', "<p>"],
			['text/html; charset="koi8-r;x"', "<p>"],
			["text/html; charset='koi8-r'", "<p>"],
			["text/html; charset=koi8-r", "\xef\xbb\xbf<meta charset=latin1>"],
			["text/html", '<META content="text/html; charset = koi8-r" HTTP-EQUIV=Content-Type>'],
			["text/html", `<title>${filler}</title><meta charset=koi8-r>`],
			["text/html", `<title>${filler}</title><p><meta charset=koi8-r>`],
			["text/html", "<p><meta charset=koi8-r>"],
			["text/html", "<meta charset=nonsense><meta charset=koi8-r>"],
			["text/html", '<!--<meta charset=koi8-r>--><script>"<meta charset=koi8-r>"</script>'],
			["text/html", "<noscript><meta charset=koi8-r></noscript>"],
			["text/html", "<meta charset=utf-16>"],
			["text/html", "<meta charset=x-user-defined>"],
			["text/html", `<meta http-equiv=content-type content='x; charset="koi8-r'>`],
			["text/html", `<meta http-equiv=content-type content='x; charset=" koi8-r "'>`],
			["text/html", `<meta http-equiv=content-type content='x; charset="koi8-r;x"'>`],
			["text/html", '<?xml version="1.0" encoding="koi8-r"?><p>'],
			["text/html", '<?xml version="1.0" encoding=" koi8-r"?><p>'],
			["text/html", `<?xml version="1.0" encoding="koi8-r'?><p>`],
			["text/html", '<?xml version="1.0" encoding="koi8-r"?><meta charset=windows-1251>'],
		];
		const page = await session.context.newPage();
		for (const [type, html] of pages) {
			const body = Buffer.from(`${html}\xe9`, "latin1");
			site.add("/page", { type, body });
			await page.goto(site.getUrl("/page"));

			const charset = (await page.evaluate(() => document.characterSet)).toLowerCase();
			const name = `${type} ${html}`;
			expect(`${name}: ${decodeText(body, { kind: "html", contentType: type }).charset}`).toBe(`${name}: ${charset}`);
		}
		await page.close();
	});

	it("reads the @charset of a style sheet as Chrome does", async () => {
		const page = await session.context.newPage();
		site.add("/page", { type: "text/html; charset=utf-8", body: "<link rel=stylesheet href=/style><p>" });
		try {
			for (const label of ["koi8-r", " koi8-r", "koi8-r ", "utf-16", "nonsense"]) {
				const body = Buffer.from(`@charset "${label}"; p { font-family: "\xcf\xf0" }`, "latin1");
				site.add("/style", { type: "text/css", body });
				await page.goto(site.getUrl("/page"));

				const font = await page.evaluate(() => getComputedStyle(document.querySelector("p")!).fontFamily);
				const { text } = decodeText(body, { kind: "css", contentType: "text/css", fallbackCharset: "utf-8" });
				expect(`${label}: ${text}`).toContain(font.replaceAll('"', ""));
			}
		} finally {
			await page.close();
		}
	});
});

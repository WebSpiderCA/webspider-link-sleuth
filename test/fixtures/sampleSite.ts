import type { FixtureSite } from "./fixtureSite";

/** A picture of one transparent pixel. */
export const PNG_BYTES = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
	"base64",
);
/** The length of the sample video, longer than the first piece a browser asks for. */
export const VIDEO_LENGTH = 50_000;

const CSS_TYPE = "text/css; charset=utf-8";
const PICTURES = [
	"/img/logo.png",
	"/img/logo,wide.png",
	"/img/page-background.png",
	"/img/style-element.png",
	"/img/style-attribute.png",
	"/img/imported.png",
];

/**
 * Write a whole page.
 * @param title Its title
 * @param body What is in its body
 * @param head What else is in its head
 * @return The HTML
 */
export function makePage(title: string, body: string, head = ""): string {
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>${head}</head>
<body><h1>${title}</h1>${body}</body></html>`;
}

/**
 * Add a small website for whole crawls, starting at "/". It has links that work, links that are broken in each of the
 * usual ways, and everything a page can use. Its picture, style and script addresses all work, except
 * /img/missing.png.
 * @param site The site to add it to
 */
export function addSamplePages(site: FixtureSite): void {
	const home = '<a href="/">Home</a>';
	site.add(
		"/",
		makePage(
			"Sample home",
			`<nav id="menu">
<a href="/about.html">About</a> <a href="/about.html#team">Team</a> <a href="/about.html#nobody">No such part</a>
<a href="/blog/">Blog</a> <a href="/deep/1.html">Deep</a> <a href="/search?q=one&amp;page=2">Search</a>
<a href="/moved">Moved</a> <a href="/refresh.html">Refresh</a> <a href="/old-letters.html">Old letters</a>
<a href="/private/secret.html">Private</a> <a href="/files/report.pdf">Report</a> <a href="/files/data.zip">Data</a>
<a href="/missing.html">Missing</a> <a href="/error">Error</a> <a href="/dropped">Dropped</a>
<a href="/no-head.html">No HEAD</a> <a href="${site.getOtherSiteUrl("/other.html")}">Other site</a>
<a href="mailto:someone@example.com">Mail</a> <a href="#menu">Menu</a> <a href="#nothing">Nothing</a>
</nav>
<img src="/img/logo.png" srcset="/img/logo.png 1x, /img/logo,wide.png 2x" alt="Logo">
<img src="/img/missing.png" alt="Missing picture">
<p style="background: url('/img/style-attribute.png')">Text</p>
<iframe src="/frame.html"></iframe>
<video src="/files/film.mp4" preload="none"></video>
<div id="late"></div>`,
			`<link rel="stylesheet" href="/css/main.css"><link rel="icon" href="/favicon.ico">
<style>h1 { background: url("/img/style-element.png") }</style><script src="/js/late-link.js" defer></script>`,
		),
	);
	site.add("/about.html", makePage("About", `<h2 id="team">Team</h2>${home} <a href="/blog/post.html">Post</a>`));
	site.add("/blog/", makePage("Blog", `<a href="post.html">Post</a> ${home}`));
	site.add("/blog/post.html", makePage("Post", '<a href="../about.html">About</a>'));
	site.add("/deep/1.html", makePage("Deep 1", '<a href="2.html">Next</a>'));
	site.add("/deep/2.html", makePage("Deep 2", '<a href="3.html">Next</a>'));
	site.add("/deep/3.html", makePage("Deep 3", home));
	site.add("/search", ({ path }) => makePage("Search", `<p>${path.replaceAll("&", "&amp;")}</p>${home}`));
	site.add("/late.html", makePage("Late", home));
	site.add("/frame.html", makePage("Frame", '<a href="/from-frame.html" target="_top">From the frame</a>'));
	site.add("/from-frame.html", makePage("From the frame", home));
	site.add("/private/secret.html", makePage("Secret", home));
	site.add("/no-head.html", { body: makePage("No HEAD", home), headStatus: 405 });
	site.add("/other.html", makePage("Other site", '<a href="/other-missing.html">Missing there</a>'));

	site.add("/moved", { redirectTo: "/moved-again", status: 301 });
	site.add("/moved-again", { redirectTo: "/about.html" });
	site.add("/refresh.html", makePage("Refresh", "", '<meta http-equiv="refresh" content="0; url=/late.html">'));
	site.add("/error", { status: 500, body: makePage("Error", "") });
	site.add("/dropped", { drop: "before" });
	site.add("/old-letters.html", {
		type: "text/html; charset=iso-8859-1",
		body: Buffer.from('<title>Café</title><a href="/late.html">Déjà vu</a>', "latin1"),
	});

	site.add("/robots.txt", { type: "text/plain", body: "User-agent: *\nDisallow: /private/\n" });
	site.add("/favicon.ico", { type: "image/png", body: PNG_BYTES });
	for (const path of PICTURES) site.add(path, { type: "image/png", body: PNG_BYTES });
	site.add("/css/main.css", {
		type: CSS_TYPE,
		body: '@import "more.css"; body { background: url(/img/page-background.png) }',
	});
	site.add("/css/more.css", { type: CSS_TYPE, body: 'h2 { background: url("../img/imported.png") }' });
	site.add("/js/late-link.js", {
		type: "text/javascript",
		body: `document.getElementById("late").innerHTML = '<a href="/late.html">Late</a>';`,
	});
	site.add("/files/report.pdf", { type: "application/pdf", body: "%PDF-1.4\n%%EOF" });
	site.add("/files/data.zip", { type: "application/zip", body: Buffer.alloc(1000, 1) });
	site.add("/files/film.mp4", { type: "video/mp4", body: Buffer.alloc(VIDEO_LENGTH, 1), hasRanges: true });
}

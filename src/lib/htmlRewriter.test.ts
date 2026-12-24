import type { RewriteContext } from "../types/mirror";

import { describe, expect, it } from "vitest";

import { rewriteHtml } from "./htmlRewriter";

const SITE = "https://example.com";
const CONTEXT: RewriteContext = {
	url: `${SITE}/docs/page.html`,
	localPath: "example.com/docs/page.html",
	savedPaths: new Map(
		[
			["/docs/page.html", "docs/page.html"],
			["/", "index.html"],
			["/a.css", "a.css"],
			["/a.js", "a.js"],
			["/a.png", "a.png"],
			["/a,b.png", "a,b.png"],
			["/it's", "it's.html"],
		].map(([path, file]) => [SITE + path, `example.com/${file}`]),
	),
};

/** Rewrite a page. */
function rewrite(html: string): string {
	return rewriteHtml(html, CONTEXT).text;
}

describe("rewriteHtml", () => {
	it.each([
		['<a href="/">', '<a href="../index.html">'],
		["<area href='/#x'>", '<area href="../index.html#x">'],
		["<a href=/none?a=1&b=2>", '<a href="https://example.com/none?a=1&amp;b=2">'],
		["<IMG SRC=/a.png ALT=x>", '<IMG SRC="../a.png" ALT=x>'],
		["<image src=/a.png>", '<image src="../a.png">'],
		["<iframe src=/>", '<iframe src="../index.html">'],
		["<frameset><frame src=/ >", '<frameset><frame src="../index.html" >'],
		["<video poster=/a.png><source src=v.mp4>", `<video poster="../a.png"><source src="${SITE}/docs/v.mp4">`],
		["<object data=/a.png>", '<object data="../a.png">'],
		["<input type=image src=/a.png>", '<input type=image src="../a.png">'],
		["<table background=/a.png>", '<table background="../a.png">'],
		["<q cite=/>", '<q cite="../index.html">'],
		["<select><option><img src=/a.png></select>", '<select><option><img src="../a.png"></select>'],
		["<template><img src=/a.png></template>", '<template><img src="../a.png"></template>'],
		["<p><body background=/a.png>", '<p><body background="../a.png">'],
		["<a href='/it&#39;s'>", '<a href="../it%27s.html">'],
	])("rewrites a link: %s", (html, rewritten) => {
		expect(rewrite(html)).toBe(rewritten);
	});

	it("changes nothing but the links", () => {
		const start =
			'\n<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN">\r\n<Html Lang=en>\t<!-- <a href="/"> -->' +
			'<script>var a = "<img src=/a.png>";</script><p>caf&eacute; &copy; 5 < 6 <b><i>x</b></i>\r\n<td><a title="/" ';
		const end = "data-src=/a.png>\0</a></nothing><textarea>\n<a href=/></textarea>";

		expect(rewrite(`${start}href=/ ${end}`)).toBe(`${start}href="../index.html" ${end}`);
	});

	it("gives the page back as it is when no link changes", () => {
		const html =
			'<!doctype html><a href=" #x">a</a><a href="">b</a><img src=""><a href="mailto:a@example.com">c</a>' +
			`<a href='https://other.test/a b'>d</a><img src="data:,"><a href="javascript:x('/')">e</a><a href="http://[">f</a>`;
		expect(rewriteHtml(html, CONTEXT)).toEqual({ text: html, linkCount: 0 });
	});

	it("counts the links that lead to saved files", () => {
		const html = '<a href=/><a href=/none><img srcset="/a.png 1x, /a.png 2x"><p style="background:url(/a.png)">';
		expect(rewriteHtml(html, CONTEXT).linkCount).toBe(4);
	});

	it("keeps the addresses in a srcset whole when they have commas", () => {
		expect(rewrite('<img srcset="/a,b.png 1x, data:image/png;base64,AA== 2x,/c,d.png, /a.png 3x">')).toBe(
			`<img srcset="../a%2Cb.png 1x, data:image/png;base64,AA== 2x,${SITE}/c,d.png, ../a.png 3x">`,
		);
		expect(rewrite('<link rel=preload as=image imagesrcset="/a.png 1x">')).toBe(
			'<link rel=preload as=image imagesrcset="../a.png 1x">',
		);
	});

	it("removes what makes Chrome refuse a saved script or style", () => {
		expect(
			rewrite('<link rel=stylesheet href=/a.css integrity="sha256-x" crossorigin><script src=/a.js charset=koi8-r>'),
		).toBe('<link rel=stylesheet href="../a.css"  ><script src="../a.js" >');
	});

	it("doesn't let a second attribute with the same name take over", () => {
		expect(rewrite("<script crossorigin src=/a.js CrossOrigin=x data-crossorigin async crossorigin></script>")).toBe(
			'<script  src="../a.js" CrossOrigin-duplicate=x data-crossorigin async crossorigin-duplicate></script>',
		);
	});

	it("keeps the checks of a script that is still online", () => {
		const html = '<script src="https://cdn.test/x.js" integrity="sha256-x" crossorigin></script>';
		expect(rewrite(html)).toBe(html);
	});

	it("removes crossorigin from pictures, video and sound, and click reports", () => {
		expect(rewrite("<img crossorigin src=/a.png><video crossorigin=anonymous><a ping=/p href=/>")).toBe(
			'<img  src="../a.png"><video ><a  href="../index.html">',
		);
	});

	it("removes a Content-Security-Policy, which would block the saved files", () => {
		expect(rewrite("<meta http-equiv=content-security-policy content=\"default-src 'self'\"><p>")).toBe("<p>");
	});

	it("changes the character set labels to UTF-8", () => {
		expect(
			rewrite('<meta charset=windows-1251><meta http-equiv="Content-Type" content="text/html; charset=koi8-r">'),
		).toBe('<meta charset="utf-8"><meta http-equiv="Content-Type" content="text/html; charset=utf-8">');
		expect(rewrite('<meta charset="UTF-8">')).toBe('<meta charset="UTF-8">');
		expect(rewrite('\ufeff<?xml version="1.0" encoding="latin1"?><p>')).toBe(
			'<?xml version="1.0" encoding="utf-8"?><p>',
		);
	});

	it("rewrites where a refresh leads", () => {
		expect(rewrite(`<meta http-equiv=Refresh content="5; URL='/it%27s'">`)).toBe(
			`<meta http-equiv=Refresh content="5; URL=&#39;${SITE}/it%27s&#39;">`,
		);
		expect(rewrite('<meta http-equiv=refresh content="0;/#x">')).toBe(
			'<meta http-equiv=refresh content="0;../index.html#x">',
		);
		expect(rewrite("<meta http-equiv=refresh content=5>")).toBe("<meta http-equiv=refresh content=5>");
		expect(rewrite("<meta name=description content='0;url=/'>")).toBe("<meta name=description content='0;url=/'>");
	});

	it("rewrites styles, and leaves a <style> that isn't CSS", () => {
		expect(rewrite("<style>p > a { background: url(/a.png) }</style>")).toBe(
			'<style>p > a { background: url("../a.png") }</style>',
		);
		expect(rewrite("<p style='background: url(\"/a.png\")'>")).toBe(
			'<p style="background: url(&quot;../a.png&quot;)">',
		);
		expect(rewrite("<style type=text/less>a{b:url(/a.png)}</style>")).toBe(
			"<style type=text/less>a{b:url(/a.png)}</style>",
		);
	});

	it("sends forms to the site, even when the page was saved", () => {
		expect(rewrite("<form action=/><button formaction=/x></button><input formaction=/>")).toBe(
			`<form action="${SITE}/"><button formaction="${SITE}/x"></button><input formaction="${SITE}/">`,
		);
	});

	it("sends a form without an address to the site's own page, as online", () => {
		const page = `${SITE}/docs/page.html`;
		expect(rewrite("<base href=/x/><FORM><form id=a action><button formaction=' '><input formaction>")).toBe(
			`<base ><FORM action="${page}"><form id=a action="${page}">` +
				`<button formaction="${page}"><input formaction="${page}">`,
		);
		expect(rewrite("<form action=><form action = ><button formaction= id=x>")).toBe(
			`<form action="${page}"><form action="${page}" ><button formaction="${SITE}/docs/id=x">`,
		);
		// "#" isn't empty: it starts from the <base>.
		expect(rewrite("<base href=/x/><form action=#>")).toBe(`<base ><form action="${SITE}/x/#">`);
		expect(rewrite("<button><input><noscript><form></form></noscript>")).toBe(
			`<button><input><noscript><form action="${page}"></form></noscript>`,
		);
	});

	it("leaves a form without an address in a srcdoc, which no site gets online either", () => {
		const html = "<iframe srcdoc='<form><form action><button formaction>'>";
		expect(rewrite(html)).toBe(html);
		expect(rewrite("<iframe srcdoc='<form action=/x>'>")).toContain(`action=&quot;${SITE}/x&quot;`);
	});

	it("keeps the page's real address in a canonical link", () => {
		expect(rewrite("<link rel='x Canonical' href=page.html>")).toBe(
			`<link rel='x Canonical' href="${SITE}/docs/page.html">`,
		);
	});

	describe("with a <base>", () => {
		it("reads the links from there, then removes its address only", () => {
			expect(
				rewrite("<base target=_blank><base href=/ target=x><base href=/y/><img src=a.png><a href=#p><a href>"),
			).toBe(
				'<base target=_blank><base  target=x><base ><img src="../a.png">' +
					'<a href="../index.html#p"><a href="../index.html">',
			);
		});

		it("ignores one in a template or in SVG, and one that isn't a web address", () => {
			const link = '<a href="https://example.com/docs/x">';

			expect(rewrite("<template><base href=/></template><a href=x>")).toBe(`<template><base ></template>${link}`);
			expect(rewrite("<svg><desc></desc><base href=/a.png /></svg><a href=x>")).toContain(link);
			expect(rewrite("<base href=data:x><a href=x>")).toBe(`<base >${link}`);
		});
	});

	it("leaves the user name and password of a <base> out of the links", () => {
		const base = "<base href='https://user:secret@example.com/'>";
		const html =
			"<a href=x><form action=x><link rel=canonical href=x><meta http-equiv=refresh content='0;x'><a href=/>";
		const text = rewrite(`${base}${html}<iframe srcdoc='<img src=x>'>`);

		expect(text).not.toContain("secret");
		expect(text).toContain(`<a href="${SITE}/x"><form action="${SITE}/x">`);
		expect(text).toContain('<a href="../index.html">');
	});

	it("ignores a <base> in a frameset, as browsers do", () => {
		expect(rewrite("<frameset><base href=/x/><frame src=a></frameset>")).toBe(
			`<frameset><base ><frame src="${SITE}/docs/a"></frameset>`,
		);
		expect(rewrite("<head><base href=/x/></head><frameset><frame src=a></frameset>")).toContain(`src="${SITE}/x/a"`);
		// Here the frameset itself is ignored.
		expect(rewrite("<p>x<frameset><base href=/x/><a href=a>")).toContain(`href="${SITE}/x/a"`);
	});

	it("rewrites links in a <noscript>, in the head and the body", () => {
		const html = "<head><noscript><img src=/a.png><style>a{b:url(/a.png)}</style></noscript><title>x</title>";
		expect(rewrite(`${html}<body><noscript><a href=/>x</a></noscript>`)).toBe(
			'<head><noscript><img src="../a.png"><style>a{b:url("../a.png")}</style></noscript><title>x</title>' +
				'<body><noscript><a href="../index.html">x</a></noscript>',
		);
	});

	it("rewrites the page in a srcdoc, which starts from this page's base", () => {
		expect(rewrite("<base href=/><iframe srcdoc='<img src=a.png><p title=&quot;x&quot;>'>")).toBe(
			'<base ><iframe srcdoc="&lt;img src=&quot;../a.png&quot;&gt;&lt;p title=&quot;x&quot;&gt;">',
		);
		const plain = "<iframe srcdoc='<p>'>";
		expect(rewrite(plain)).toBe(plain);
	});

	it("rewrites links in SVG, but not the ones to a part of the same drawing", () => {
		expect(
			rewrite(
				"<base href=/><svg><a xlink:href=a.png /><image href=a.png /><use href=#i /><rect fill=url(#g) mask=url(a.png#m) />" +
					"<style>a{b:url(a.png?x=1&amp;y)} b > c {}</style></svg>",
			),
		).toBe(
			'<base ><svg><a xlink:href="../a.png" /><image href="../a.png" /><use href=#i />' +
				'<rect fill=url(#g) mask="url(&quot;../a.png#m&quot;)" />' +
				`<style>a{b:url(&quot;${SITE}/a.png?x=1&amp;y&quot;)} b &gt; c {}</style></svg>`,
		);
	});

	it("rewrites the styles of the <svg> itself, wherever it is", () => {
		const svg = "<svg filter=url(/f.svg#f) fill=url(#g) mask=url(/a.png#m)>";
		const rewritten = `<svg filter="url(&quot;${SITE}/f.svg#f&quot;)" fill=url(#g) mask="url(&quot;../a.png#m&quot;)">`;

		expect(rewrite(svg)).toBe(rewritten);
		expect(rewrite(`<svg><foreignObject>${svg}`)).toBe(`<svg><foreignObject>${rewritten}`);
		expect(rewrite("<p fill=url(/a.png)>")).toBe("<p fill=url(/a.png)>");
	});

	it("leaves what only has the name of an HTML tag in SVG", () => {
		const html =
			"<svg><form action=/x></form><form></form><iframe src=/ srcdoc='<img src=/a.png>'></iframe><video poster=/a.png srcset=/a.png /></svg>";
		expect(rewrite(html)).toBe(html);
	});

	it("removes the crossorigin of a picture under its other names, which Chrome refuses from disk", () => {
		expect(rewrite("<image src=/a.png crossorigin=>")).toBe('<image src="../a.png" >');
		expect(rewrite("<svg><image crossorigin href=/a.png /></svg>")).toBe('<svg><image  href="../a.png" /></svg>');
	});

	it("counts each link once", () => {
		expect(rewriteHtml("<svg><a href=/>x</a></svg><a href=/>x</a>", CONTEXT).linkCount).toBe(2);
	});

	it("treats HTML inside SVG as HTML", () => {
		expect(
			rewrite(
				"<svg><foreignObject><style>a > b{c:url(/a.png)}</style><img crossorigin src=/a.png></foreignObject></svg>",
			),
		).toBe('<svg><foreignObject><style>a > b{c:url("../a.png")}</style><img  src="../a.png"></foreignObject></svg>');
	});

	it("can't be made to write markup by an address", () => {
		const html = `<a href='/"><script>alert(1)</script>'><style>a{b:url("/</style><script>")}</style>`;
		const text = rewrite(html);

		expect(text).toContain('<a href="https://example.com/%22%3E%3Cscript%3Ealert(1)%3C/script%3E">');
		// The style really ends there, so the rest is a script of the page's own.
		expect(text.endsWith('</style><script>")}</style>')).toBe(true);
	});

	it("isn't stopped by crafted nesting", () => {
		const startedAt = performance.now();
		const deep = `${"<div>".repeat(50_000)}<a href=/>${"<noscript>".repeat(50_000)}${"<b><p>".repeat(500)}`;
		expect(rewrite(deep)).toContain('<a href="../index.html">');

		let nested = "<img src=/a.png>";
		for (let depth = 0; depth < 8; depth++)
			nested = `<iframe srcdoc="${nested.replace(/[&"]/g, (c) => `&#${c.charCodeAt(0)};`)}">`;
		expect(rewrite(nested)).toMatch(/^<iframe srcdoc=/);
		expect(performance.now() - startedAt).toBeLessThan(10_000);
	});
});

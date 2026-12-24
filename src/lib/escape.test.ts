import { parse, parseFragment } from "parse5";
import { describe, expect, it } from "vitest";

import { runInNewContext } from "node:vm";

import { escapeCsvField, escapeHtml, escapeXml, toScriptJson } from "./escape";

/** Text with everything that could break out of HTML. */
const HOSTILE_TEXT = `"'><script>alert(1)</script><!-- &amp; ]]> </style>`;

/**
 * Split CSV text into cells as a spreadsheet does.
 * @param csv The CSV text
 * @param separator What the spreadsheet is set to split at
 * @return The cells of all rows
 */
function readCells(csv: string, separator: string): string[] {
	const cells: string[] = [];
	let cell = "";
	let isQuoted = false;
	for (let i = 0; i < csv.length; i++) {
		const character = csv[i];
		if (character === '"' && isQuoted && csv[i + 1] === '"') cell += csv[i++];
		else if (character === '"' && (isQuoted || cell === "")) isQuoted = !isQuoted;
		else if (!isQuoted && (character === separator || character === "\n" || character === "\r")) {
			cells.push(cell);
			cell = "";
		} else cell += character;
	}
	return [...cells, cell];
}

describe("escapeHtml", () => {
	it("keeps hostile text as text between tags and in quoted attributes", () => {
		const escaped = escapeHtml(HOSTILE_TEXT);
		const fragment = parseFragment(`<p title="${escaped}" lang='${escaped}'>${escaped}</p>`);

		expect(fragment.childNodes).toHaveLength(1);
		expect(fragment.childNodes[0]).toMatchObject({
			nodeName: "p",
			attrs: [
				{ name: "title", value: HOSTILE_TEXT },
				{ name: "lang", value: HOSTILE_TEXT },
			],
			childNodes: [{ nodeName: "#text", value: HOSTILE_TEXT }],
		});
	});
});

describe("escapeXml", () => {
	it("escapes markup", () => {
		expect(escapeXml(`<a b="c" d='e'>&`)).toBe("&lt;a b=&quot;c&quot; d=&#39;e&#39;&gt;&amp;");
	});

	it("replaces characters XML doesn't allow, and keeps the rest", () => {
		expect(escapeXml("a\u0001b\ud800c\uffffd\t\n😀é")).toBe("a\ufffdb\ufffdc\ufffdd\t\n😀é");
	});
});

describe("toScriptJson", () => {
	it("can't be closed or commented out by the data in it", () => {
		const data = { [HOSTILE_TEXT]: [HOSTILE_TEXT, "<!--<script>", "\u2028\u2029", 1, null] };
		const json = toScriptJson(data);
		expect(json).not.toMatch(/[<>&\u2028\u2029]/);

		const scripts: string[] = [];
		const document = parse(`<head><script type="application/json">${json}</script></head>`);
		const html = document.childNodes[0];
		const head = "childNodes" in html ? html.childNodes[0] : null;
		for (const node of head && "childNodes" in head ? head.childNodes : []) {
			if ("childNodes" in node) for (const text of node.childNodes) if ("value" in text) scripts.push(text.value);
		}
		expect(scripts).toHaveLength(1);
		expect(JSON.parse(scripts[0])).toEqual(data);
		expect(JSON.stringify(runInNewContext(`(${json})`))).toBe(JSON.stringify(data));
	});

	it("writes what JSON can't hold as null", () => {
		for (const value of [undefined, null, () => 1, Symbol("a")]) expect(toScriptJson(value)).toBe("null");
		expect(toScriptJson([undefined, 0, "", false])).toBe('[null,0,"",false]');
	});
});

describe("escapeCsvField", () => {
	it("quotes a field only when it needs it", () => {
		expect(escapeCsvField("plain text")).toBe("plain text");
		expect(escapeCsvField('a "b", c')).toBe('"a ""b"", c"');
		expect(escapeCsvField("two\r\nlines")).toBe('"two\r\nlines"');
		expect(escapeCsvField(" spaces ")).toBe('" spaces "');
	});

	it("keeps numbers as numbers, and leaves missing values empty", () => {
		expect(escapeCsvField(-5)).toBe("-5");
		expect(escapeCsvField(200)).toBe("200");
		for (const value of [null, undefined, "", NaN]) expect(escapeCsvField(value)).toBe("");
	});

	it("marks text that starts a formula", () => {
		for (const text of ["=1+1", "+1", "-1", "@SUM(A1)", "＝1+1", '=HYPERLINK("https://evil.example")']) {
			expect(readCells(escapeCsvField(text), ","), text).toEqual([`'${text}`]);
		}
		expect(escapeCsvField("  =1+1")).toBe("'  =1+1");
	});

	it("leaves these characters alone where they can't start a cell", () => {
		for (const text of ["https://example.com/?a=1&b=-2", "a - b", "me@example.com"]) {
			expect(escapeCsvField(text)).toBe(text);
		}
	});

	it("never gives a cell that starts a formula, whatever the spreadsheet splits at", () => {
		const texts = [
			"=1",
			"\t=1",
			"\r=1",
			"\n =1",
			"a;=1;",
			"a;  =1",
			'a";=1',
			"a\t@b",
			"\r\n-1",
			";;+1",
			'"=1',
			"\f=1",
			"\v+1",
			"\u00a0@b",
		];
		const quotedTexts = [';"=1+1', 'a;" =1', 'a; "=1', 'a;"" "=1', '\t"@b', '\n"-1', '";"=1', '";=1"'];
		for (const text of [...texts, ...quotedTexts]) {
			for (const fields of [["x", text, "y"], [text, "y"], [text, text], [text]]) {
				const row = fields.map(escapeCsvField).join(",");
				for (const separator of [",", ";", "\t"]) {
					for (const cell of readCells(row, separator)) expect(cell, JSON.stringify(row)).not.toMatch(/^\s*[=+\-@]/);
				}
			}
		}
	});
});

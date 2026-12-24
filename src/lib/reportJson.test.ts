import { expect, it } from "vitest";

import { makeFullFindings } from "../../test/fixtures/sampleFindings";
import { buildCheckReport } from "./checkReport";
import { toScriptJson } from "./escape";
import { renderJson } from "./reportJson";

it("writes what JSON.parse reads back", () => {
	const report = buildCheckReport(makeFullFindings());
	expect(JSON.parse([...renderJson(report)].join(""))).toEqual(report);
});

it.each([{}, { a: [] }, { a: undefined, b: 1 }, { "": [null], c: { d: [1, 2] } }, { a: ['"\n\ud800'] }])(
	"writes %o as JSON.stringify would",
	(value) => {
		expect(JSON.parse([...renderJson(value)].join(""))).toEqual(JSON.parse(JSON.stringify(value)));
	},
);

it("writes one list item a piece, so that no piece grows with the report", () => {
	const pieces = [...renderJson({ urls: Array.from({ length: 1000 }, (_item, i) => ({ url: `u${i}` })) })];
	expect(pieces.length).toBeGreaterThan(1000);
	expect(Math.max(...pieces.map((piece) => piece.length))).toBeLessThan(30);
});

it("can write JSON that is safe inside a script element", () => {
	const json = [...renderJson({ "</script>": ["</script>"], b: "<!--" }, toScriptJson)].join("");
	expect(json).not.toContain("<");
	expect(JSON.parse(json)).toEqual({ "</script>": ["</script>"], b: "<!--" });
});

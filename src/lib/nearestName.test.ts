import { describe, expect, it } from "vitest";

import { FLAGS } from "./commandFlags";
import { findNearestName } from "./nearestName";

const NAMES = FLAGS.map(({ name }) => name);

describe("findNearestName", () => {
	it("finds the name behind a typing mistake", () => {
		const cases = {
			"max-ulrs": "max-urls",
			max_urls: "max-urls",
			Depth: "depth",
			dept: "depth",
			hedaer: "header",
			"no-anchor": "no-anchors",
			conc: "concurrency",
			"cookies-file": "cookie-file",
			cook: "cookie",
		};
		for (const [typed, name] of Object.entries(cases)) expect(findNearestName(typed, NAMES), typed).toBe(name);
	});

	it("doesn't guess when nothing is near", () => {
		for (const typed of ["", "x", "zzzzzz", "gui", "x".repeat(5000)]) {
			expect(findNearestName(typed, NAMES), typed.slice(0, 10)).toBeNull();
		}
	});
});

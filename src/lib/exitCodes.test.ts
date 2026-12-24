import { describe, expect, it } from "vitest";

import { EXIT_CODE_TEXTS, EXIT_CODES } from "./exitCodes";

describe("EXIT_CODES", () => {
	it("are all different and all explained", () => {
		expect(EXIT_CODES).toEqual({ ok: 0, brokenLinks: 1, wrongUsage: 2, failed: 3, cancelled: 130 });
		expect(EXIT_CODE_TEXTS.map(([code]) => code)).toEqual(Object.values(EXIT_CODES));
	});
});

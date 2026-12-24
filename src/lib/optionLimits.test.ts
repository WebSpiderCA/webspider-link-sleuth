import { describe, expect, it } from "vitest";

import { CHECK_DEFAULTS, MIRROR_DEFAULTS, NUMBER_LIMITS } from "./optionLimits";

describe("the defaults", () => {
	it("are the ones people know from the prototype", () => {
		const common = { concurrency: 4, delayMs: 100, timeoutMs: 30_000, waitMs: 0, maxUrls: 5000, lang: "en-US" };

		expect(CHECK_DEFAULTS).toMatchObject({ ...common, depth: null, checkAnchors: true, noExternal: false });
		expect(MIRROR_DEFAULTS).toMatchObject({ ...common, depth: 5, convertLinks: true, hostFolders: true });
		expect(MIRROR_DEFAULTS.maxFileBytes).toBe(104_857_600);
		expect(MIRROR_DEFAULTS.maxTotalBytes).toBe(5_368_709_120);
	});

	it("are within the limits", () => {
		for (const defaults of [CHECK_DEFAULTS, MIRROR_DEFAULTS]) {
			for (const [name, { min, max }] of Object.entries(NUMBER_LIMITS)) {
				const value = defaults[name as keyof typeof NUMBER_LIMITS] ?? min;
				expect(value, name).toBeGreaterThanOrEqual(min);
				expect(value, name).toBeLessThanOrEqual(max);
			}
		}
	});
});

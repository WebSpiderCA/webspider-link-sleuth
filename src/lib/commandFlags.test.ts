import { describe, expect, it } from "vitest";

import { COMMAND_NAMES, FLAG_GROUPS, FLAGS, getCommandFlags } from "./commandFlags";
import { CHECK_DEFAULTS, MIRROR_DEFAULTS } from "./optionLimits";

/** Settings that are given by options of the same name or by files, or that have none. */
const WITHOUT_DEFAULT = ["userAgent"];

describe("FLAGS", () => {
	it("has every option of the prototype, and the new ones", () => {
		const names = getCommandFlags("check").map(({ name }) => name);

		expect(names).toEqual(expect.arrayContaining(["no-anchors", "no-external", "check-mailto", "fail-on-broken"]));
		expect(FLAGS.map(({ name }) => name).sort()).toMatchInlineSnapshot(`
			[
			  "accept",
			  "block-media",
			  "browser",
			  "check-mailto",
			  "concurrency",
			  "cookie",
			  "cookie-file",
			  "delay",
			  "depth",
			  "exclude",
			  "fail-on-broken",
			  "headed",
			  "header",
			  "header-file",
			  "help",
			  "ignore-https-errors",
			  "ignore-robots",
			  "include",
			  "json",
			  "lang",
			  "max-size",
			  "max-total-size",
			  "max-urls",
			  "no-anchors",
			  "no-convert-links",
			  "no-external",
			  "no-host-dirs",
			  "no-open",
			  "no-parent",
			  "output",
			  "port",
			  "profile",
			  "quiet",
			  "reject",
			  "same-domain",
			  "skip-existing",
			  "span-hosts",
			  "timeout",
			  "url-file",
			  "user-agent",
			  "verbose",
			  "wait",
			]
		`);
	});

	it("gives every setting of both commands", () => {
		for (const [command, defaults] of [["check", CHECK_DEFAULTS] as const, ["mirror", MIRROR_DEFAULTS] as const]) {
			const options = getCommandFlags(command).flatMap(({ option }) => option ?? []);
			expect(options.sort(), command).toEqual([...Object.keys(defaults), ...WITHOUT_DEFAULT].sort());
		}
	});

	it("turns each switch to what isn't its default", () => {
		for (const command of COMMAND_NAMES) {
			const defaults: Record<string, unknown> = { ...(command === "check" ? CHECK_DEFAULTS : MIRROR_DEFAULTS) };
			for (const { name, option, setsTo } of getCommandFlags(command)) {
				if (setsTo !== undefined) expect(defaults[option ?? ""], name).toBe(!setsTo);
			}
		}
	});

	it("has each name once, in a group that the help shows", () => {
		const names = FLAGS.flatMap(({ name, short }) => (short ? [name, short] : [name]));

		expect(new Set(names).size).toBe(names.length);
		expect(FLAGS.every(({ group }) => Object.values(FLAG_GROUPS).includes(group))).toBe(true);
	});
});

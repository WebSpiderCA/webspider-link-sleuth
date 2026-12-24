import type { IncomingMessage, ServerResponse } from "node:http";

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { MirrorSite } from "./mirrorSite";

// What it sends is tested over a connection, in contentServer.test.ts.

let folder: string;

beforeEach(async () => {
	folder = await mkdtemp(join(tmpdir(), "webspider-site-"));
});

afterEach(async () => {
	await rm(folder, { recursive: true, force: true });
});

/** Ask for a file. */
function ask(site: MirrorSite, path: string): Promise<void> {
	return site.handle({} as IncomingMessage, {} as ServerResponse, path);
}

describe("MirrorSite", () => {
	it("has nothing to show when the list of files is gone, or holds something else", async () => {
		const site = new MirrorSite(folder);
		await expect(ask(site, "")).rejects.toThrow("isn't there");
		for (const text of ["[]", "null", '{"entries":{}}', '{"entries":[null,{"relPath":1}]}']) {
			await writeFile(join(folder, "mirror.json"), text);
			for (const path of ["", "1", "constructor", "__proto__"]) {
				await expect(ask(site, path)).rejects.toThrow("isn't there");
			}
		}
	});

	it("fails when the list of files is damaged", async () => {
		await writeFile(join(folder, "mirror.json"), "{");
		await expect(ask(new MirrorSite(folder), "")).rejects.toThrow(SyntaxError);
	});
});

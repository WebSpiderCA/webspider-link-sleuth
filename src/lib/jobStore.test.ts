import type { SavedJob } from "./jobStore";
import type { JobView } from "../types/app";

import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { JobStore } from "./jobStore";

const LOGGER = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
const ID = "0123456789abcdef";

let dir: string;
let store: JobStore;

beforeEach(async () => {
	vi.clearAllMocks();
	dir = await mkdtemp(join(tmpdir(), "webspider-jobs-"));
	store = new JobStore(dir, LOGGER);
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

/** Make what is kept of a job. */
function makeJob(id = ID, view: Partial<JobView> = {}): SavedJob {
	const job = { id, mode: "check", status: "finished", folder: resolve("/out"), createdAt: "2026", settings: {} };
	return {
		format: 1,
		view: { ...job, ...view } as JobView,
		log: [],
		result: null,
		fileNames: ["report.html"],
		hasPage: true,
	};
}

describe("JobStore", () => {
	it("gives back what it kept, until it is removed", async () => {
		const jobs = [makeJob(), makeJob("fedcba9876543210")];
		for (const job of jobs) await store.save(job);
		expect(await store.load()).toEqual(jobs);

		await store.remove(ID);
		await store.remove(ID);
		expect(await store.load()).toEqual([jobs[1]]);
		expect(LOGGER.warn).not.toHaveBeenCalled();
	});

	it("leaves out files that it can't use, with a warning, and never touches them", async () => {
		await store.save(makeJob());
		const damaged = [
			"{",
			JSON.stringify({ ...makeJob(), format: 2 }),
			JSON.stringify(makeJob("1111111111111111")),
			JSON.stringify(makeJob("4000000000000000", { folder: "../somewhere" })),
			JSON.stringify(makeJob("5000000000000000", { status: "running" })),
			JSON.stringify({ ...makeJob("6000000000000000"), fileNames: [1] }),
			// As a text, this is "finished".
			JSON.stringify(makeJob("7000000000000000", { status: ["finished"] as unknown as JobView["status"] })),
			JSON.stringify(makeJob("8000000000000000", { mode: ["check"] as unknown as JobView["mode"] })),
		];
		for (const [i, text] of damaged.entries()) await writeFile(join(dir, `${i + 1}000000000000000.json`), text);
		await writeFile(join(dir, "notes.json"), "mine");

		expect((await store.load()).map(({ view }) => view.id)).toEqual([ID]);
		expect(LOGGER.warn).toHaveBeenCalledTimes(damaged.length);
		expect(await readdir(dir)).toHaveLength(damaged.length + 2);
		expect(await readFile(join(dir, "notes.json"), "utf8")).toBe("mine");
	});

	it("only warns when it can't write", async () => {
		await rm(dir, { recursive: true });
		await store.save(makeJob());
		expect(LOGGER.warn).toHaveBeenCalledWith(expect.stringContaining("won't be in the list"));
	});
});

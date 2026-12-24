import type { AppEvent, JobResult } from "../types/app";

import { realpathSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeJobs, makePlan } from "../../test/fixtures/fakeJobs";
import { EventHub } from "./eventHub";
import { JobManager } from "./jobManager";
import { JobStore } from "./jobStore";
import { OutputPlaces } from "./outputPlaces";

const LOGGER = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
const LINKS = { main: "http://x.localhost/", files: [] };
const OLD_COPY = { result: { mode: "mirror", isOldCopyKept: true } as JobResult };

let dir: string;
let places: OutputPlaces;
let hub: EventHub;
let work: FakeJobs;
let manager: JobManager;
const sites = { addSite: vi.fn(() => LINKS), removeSite: vi.fn() };

beforeEach(async () => {
	vi.clearAllMocks();
	// Windows can give the temporary folder by its short name, and jobs get the real one.
	dir = realpathSync.native(await mkdtemp(join(tmpdir(), "webspider-manager-")));
	places = new OutputPlaces(dir);
	places.open();
	hub = new EventHub();
	work = new FakeJobs();
	manager = makeManager();
});

afterEach(async () => {
	await manager.close();
	hub.close();
	await rm(dir, { recursive: true, force: true });
});

/** Make a manager with the same folder, as the next session does. */
function makeManager(): JobManager {
	const store = new JobStore(places.getJobsDir(), LOGGER);
	return new JobManager({ hub, places, store, sites, runJob: work.getRunner(), logger: LOGGER });
}

/** Add a job that writes in a folder with this name. */
function add(name: string, changes: Record<string, unknown> = {}): string {
	return manager.addJob(makePlan({ output: { place: "base", name }, ...changes })).id;
}

/** Get each job's status, by the name of its folder, oldest first. */
function getStatuses(): string[] {
	const views = manager.getViews().reverse();
	return views.map(({ folder, status }) => `${folder.slice(dir.length).replace(/^.*[\\/]/, "")} ${status}`);
}

/** Wait until the jobs are like this. */
async function waitFor(...statuses: string[]): Promise<void> {
	await vi.waitFor(() => expect(getStatuses()).toEqual(statuses));
}

describe("JobManager", () => {
	it("runs two jobs at once, and the others in turn", async () => {
		for (const name of ["a", "b", "c", "d"]) add(name);
		expect(getStatuses()).toEqual(["a running", "b running", "c queued", "d queued"]);

		work.getRuns()[1].end();
		await waitFor("a running", "b finished", "c running", "d queued");
		work.getRuns()[0].fail(new Error("No browser."));
		await waitFor("a failed", "b finished", "c running", "d running");
		expect(manager.getViews().find(({ status }) => status === "failed")).toMatchObject({ error: "No browser." });
	});

	it("counts the jobs that ending the app would stop: running, stopping and waiting ones", async () => {
		expect(manager.countActive()).toBe(0);
		const ids = ["a", "b", "c", "d"].map((name) => add(name));
		expect(manager.countActive()).toBe(4);
		// One that waits has ended at once, and one that runs only when its result is there.
		manager.cancelJob(ids[3]);
		manager.cancelJob(ids[0]);
		expect(manager.countActive()).toBe(3);
		await waitFor("a cancelled", "b running", "c running", "d cancelled");
		expect(manager.countActive()).toBe(2);
	});

	it("goes on after a job that fails in a way nobody thought of", async () => {
		const store = new JobStore(places.getJobsDir(), LOGGER);
		const runJob = vi.fn(() => {
			throw new TypeError("x is undefined");
		});
		const other = new JobManager({ hub, places, store, sites, runJob, logger: LOGGER });
		const { id } = other.addJob(makePlan());
		await vi.waitFor(() => expect(other.getDetail(id).job).toMatchObject({ status: "failed" }));
		expect(other.addJob(makePlan()).status).toBe("failed");
		await other.close();
	});

	it("runs jobs that share the browser profile one after the other, and lets others pass", async () => {
		const keepLogins = { settings: { keepLogins: true } };
		add("a", keepLogins);
		add("b", keepLogins);
		add("c");
		expect(getStatuses()).toEqual(["a running", "b queued", "c running"]);
		work.getRuns()[0].end();
		await waitFor("a finished", "b running", "c running");
	});

	it("refuses a job when too many wait", () => {
		for (let i = 0; i < 12; i++) add(`job ${i}`);
		expect(() => add("one more")).toThrow("jobs are waiting already");
		expect(manager.getViews()).toHaveLength(12);
	});

	it("refuses two jobs in one folder, waiting ones included, until the first has ended", async () => {
		for (const name of ["a", "b", "c"]) add(name);
		expect(() => add("c")).toThrow("Another job is writing");
		work.getRuns()[0].end();
		await waitFor("a finished", "b running", "c running");
		expect(() => add("a")).not.toThrow();
	});

	it("cancels a job that waits, one that runs, and nothing else", async () => {
		const ids = ["a", "b", "c"].map((name) => add(name));
		expect(manager.cancelJob(ids[2]).status).toBe("cancelled");
		expect(manager.cancelJob(ids[0]).status).toBe("stopping");
		await waitFor("a cancelled", "b running", "c cancelled");
		expect(() => manager.cancelJob(ids[0])).toThrow("has ended");
		expect(() => manager.cancelJob("0")).toThrow("isn't in the list");
	});

	it("gives a job its links before it tells its end", async () => {
		const id = add("a");
		work.getRuns()[0].end();
		await waitFor("a finished");
		expect(sites.addSite).toHaveBeenCalledWith(id, expect.objectContaining({ mode: "check", hasPage: true }));
		expect(manager.getDetail(id)).toMatchObject({ job: { links: LINKS }, seq: hub.getSeq() });
	});

	it("leaves a job as it ended when its result can't be shown, also after a restart, and goes on", async () => {
		sites.addSite.mockImplementation(() => {
			throw new Error("No room.");
		});
		try {
			for (const name of ["a", "b", "c"]) add(name);
			work.getRuns()[0].end();
			await waitFor("a finished", "b running", "c running");
			expect(manager.getViews().at(-1)).toMatchObject({ error: null, hasResult: true, links: null });
			expect(LOGGER.error).toHaveBeenCalledWith(expect.stringContaining("can't be shown: No room."));
			await manager.close();
			const next = makeManager();
			await next.load();
			expect(next.getViews()).toHaveLength(3);
		} finally {
			sites.addSite.mockImplementation(() => LINKS);
		}
	});

	it("removes a job that has ended, and only from the list", async () => {
		const id = add("a");
		expect(() => manager.removeJob(id)).toThrow("Cancel it first");
		work.getRuns()[0].end();
		await waitFor("a finished");
		manager.removeJob(id);
		expect(manager.getViews()).toEqual([]);
		expect(sites.removeSite).toHaveBeenCalledWith(id);
		await manager.close();
		// Also when the job was still being written to the disk.
		expect(await readdir(places.getJobsDir())).toEqual([]);
	});

	it("puts a job in place of the earlier one whose result it replaced", async () => {
		const first = add("a");
		work.getRuns()[0].end();
		await waitFor("a finished");
		const second = manager.addJob(makePlan({ output: { job: first } })).id;
		work.getRuns()[1].fail(new Error("Nothing came of it."));
		await waitFor("a finished", "a failed");
		manager.addJob(makePlan({ output: { job: second } }));
		work.getRuns()[2].end();
		await waitFor("a finished");
		expect(() => manager.addJob(makePlan({ output: { job: first } }))).toThrow("no such job");
	});

	it("keeps the earlier mirror in the list when its copy stayed", async () => {
		add("a", { mode: "mirror" });
		work.getRuns()[0].end();
		await waitFor("a finished");
		add("a", { mode: "mirror" });
		work.getRuns()[1].end({ ...OLD_COPY, stopReason: "cancelled" });
		await waitFor("a finished", "a cancelled");
		await manager.close();
		expect(manager.getViews()).toHaveLength(2);
	});

	it("cancels everything when the app closes, waits for it, and takes no more", async () => {
		for (const name of ["a", "b", "c"]) add(name);
		await manager.close();
		expect(getStatuses()).toEqual(["a cancelled", "b cancelled", "c cancelled"]);
		expect(work.getRuns()).toHaveLength(2);
		expect(await readdir(places.getJobsDir())).toHaveLength(3);
		expect(() => add("d")).toThrow("closing");
	});

	it("knows the jobs of earlier sessions, in order", async () => {
		const id = add("a");
		work.getRuns()[0].end();
		await waitFor("a finished");
		await new Promise((resolve) => setTimeout(resolve, 5));
		add("b");
		await manager.close();

		const next = makeManager();
		await next.load();
		expect(next.getViews().map(({ status }) => status)).toEqual(["cancelled", "finished"]);
		expect(next.getDetail(id)).toMatchObject({ job: { links: LINKS }, result: { mode: "check" } });
		expect(next.addJob(makePlan({ output: { job: id } })).folder).toBe(join(dir, "a"));
		await next.close();
	});

	it("forgets the oldest jobs beyond a hundred", async () => {
		const removed: AppEvent[] = [];
		const publish = vi.spyOn(hub, "publish");
		for (let i = 0; i < 103; i++) {
			add(`job ${i}`);
			work.getRuns()[i].end();
			await vi.waitFor(() => expect(manager.getViews()[0].status).toBe("finished"), { interval: 1 });
		}
		await manager.close();
		for (const [event] of publish.mock.calls) if (event.type === "removed") removed.push({ seq: 0, ...event });
		expect(removed).toHaveLength(3);
		expect(manager.getViews()).toHaveLength(100);
		expect(getStatuses()[0]).toBe("job 3 finished");
		expect(await readdir(places.getJobsDir())).toHaveLength(100);
	});
});

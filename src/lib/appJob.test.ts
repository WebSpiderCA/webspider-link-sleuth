import type { AppEventData, JobView } from "../types/app";
import type { JobExtras } from "./jobRunner";

import { beforeEach, describe, expect, it } from "vitest";

import { makePlan } from "../../test/fixtures/fakeJobs";
import { createJob } from "./appJob";

const PROBLEM = {
	type: "result",
	url: "https://site.test/a",
	status: "broken",
	kind: "page",
	httpStatus: 404,
} as const;
const END = { result: { mode: "check" }, stopReason: null, stopError: null, fileNames: ["report.html"], hasPage: true };
type End = Parameters<ReturnType<typeof createJob>["setEnd"]>[0];

let events: AppEventData[];

beforeEach(() => {
	events = [];
});

/** Make a job that waits for its turn. */
function makeJob(settings: Record<string, unknown> = {}): ReturnType<typeof createJob> {
	return createJob(makePlan({ settings }), "/out/a", (data) => void events.push(structuredClone(data)));
}

/** Make a job and start it. */
function startJob(settings?: Record<string, unknown>): { job: ReturnType<typeof createJob>; run: JobExtras } {
	const job = makeJob(settings);
	return { job, run: job.start() };
}

/** Get the views that were told. */
function getViews(): JobView[] {
	return events.filter((event) => event.type === "job").map(({ job }) => job);
}

describe("AppJob", () => {
	it("goes from its turn to its end, and tells each step", () => {
		const { job, run } = startJob();
		run.onEvent({ type: "phase", phase: "crawling" });
		run.onEvent({ ...PROBLEM, status: "ok", problem: "" });
		run.onEvent({ type: "progress", found: 2, finished: 1, broken: 0, blocked: 0, pagesRead: 1 });
		job.setEnd(END as unknown as End);
		job.setLinks({ main: "http://x.localhost/", files: [] });
		job.tell();

		expect(getViews().map(({ status, phase, lastUrl }) => [status, phase, lastUrl])).toEqual([
			["running", null, ""],
			["running", "crawling", ""],
			["running", "crawling", PROBLEM.url],
			["finished", null, PROBLEM.url],
		]);
		const view = job.getView();
		expect(view).toMatchObject({ hasResult: true, links: { main: "http://x.localhost/" }, progress: { found: 2 } });
		expect(view.endedAt).not.toBeNull();
		expect(job.getDetail().result).toEqual({ mode: "check" });
	});

	it("gives the crawl the job's folder", () => {
		const job = makeJob();
		expect(job.start().plan.options.outputDir).toBe("/out/a");
	});

	it("cancels a job that waits at once, and one that runs when its result is written", () => {
		const waiting = makeJob();
		expect(waiting.cancel()).toBe(true);
		expect(waiting.getStatus()).toBe("cancelled");
		expect(waiting.cancel()).toBe(false);

		const { job, run } = startJob();
		expect(job.cancel()).toBe(true);
		expect(job.getStatus()).toBe("stopping");
		expect(run.signal.aborted).toBe(true);
		expect(job.cancel()).toBe(false);
		job.setEnd({ ...END, stopReason: "cancelled" } as unknown as End);
		expect(job.getView()).toMatchObject({ status: "cancelled", hasResult: true, error: null });
	});

	it("tells a job that was cancelled before it had anything from one that failed", () => {
		const { job, run } = startJob();
		job.cancel();
		job.setFailure(run.signal.reason);
		expect(job.getView()).toMatchObject({ status: "cancelled", hasResult: false, error: null });

		const other = startJob();
		other.job.cancel();
		other.job.setFailure(new Error("The disk is full."));
		expect(other.job.getView()).toMatchObject({ status: "failed", hasResult: false, error: "The disk is full." });
		expect(other.job.getDetail().log.at(-1)).toMatchObject({ level: "error", text: "ERROR: The disk is full." });
	});

	it("is failed, with its result, when the crawl stopped by itself", () => {
		const { job } = startJob();
		job.setEnd({ ...END, stopReason: "failed", stopError: "The browser is gone." } as unknown as End);
		expect(job.getView()).toMatchObject({ status: "failed", hasResult: true, error: "The browser is gone." });
	});

	it("keeps the first problems, and drops one that turns out to work", () => {
		const { job, run } = startJob();
		for (let i = 0; i < 120; i++) run.onEvent({ ...PROBLEM, url: `https://site.test/${i}`, problem: "HTTP 404" });
		expect(job.getDetail().problems).toHaveLength(100);
		run.onEvent({ ...PROBLEM, url: "https://site.test/5", status: "ok", problem: "" });
		run.onEvent({ ...PROBLEM, url: "https://site.test/new", status: "ok", problem: "" });

		expect(job.getDetail().problems).toHaveLength(99);
		const told = events.filter((event) => event.type === "problem");
		expect(told).toHaveLength(101);
		expect(told.at(-1)).toMatchObject({ result: { url: "https://site.test/5", status: "ok" } });
	});

	it("keeps secrets out of everything it tells, whatever they are called, and forgets them at the end", () => {
		const { job, run } = startJob({ headers: [{ name: "X-Check", value: "hidden-1" }], userAgent: "hidden-2" });
		run.logger.info("Sent hidden-1.\nAuthorization: hidden-3");
		run.logger.debug("hidden-1");
		run.onEvent({ ...PROBLEM, problem: "Refused hidden-2" });
		job.setFailure(new Error("Can't send hidden-1"));
		job.tell();

		const told = JSON.stringify([events, job.getDetail(), job.getSaved()]);
		expect(told).not.toContain("hidden");
		expect(job.getDetail().log[0].text).toBe("Sent <SECRET>. Authorization: <SECRET>");
		expect(() => job.start()).toThrow("has ended");
	});

	it("tells nothing more once it has ended, since it can't hide the secrets any more", () => {
		const { job, run } = startJob({ userAgent: "hidden-1" });
		job.setEnd(END as unknown as End);
		const count = events.length;
		run.logger.warn("Late: hidden-1");
		run.onEvent({ ...PROBLEM, problem: "hidden-1" });
		run.onEvent({ type: "phase", phase: "crawling" });
		job.setFailure(new Error("hidden-1"));
		expect(events).toHaveLength(count);
		expect(job.getView()).toMatchObject({ status: "finished", phase: null, error: null, lastUrl: "" });
		expect(JSON.stringify(job.getSaved())).not.toContain("hidden");
	});

	it("keeps the newest lines of a long log", () => {
		const { job, run } = startJob();
		for (let i = 0; i < 600; i++) run.logger.warn(`Line ${i}`);
		const { log } = job.getDetail();
		expect(log).toHaveLength(500);
		expect(log.at(-1)?.text).toBe("Line 599");
	});

	it("is kept without the addresses of its result, which only work until the app closes", () => {
		const { job } = startJob();
		job.setEnd(END as unknown as End);
		job.setLinks({ main: "http://x.localhost/", files: [] });
		expect(job.getSaved().view.links).toBeNull();
		expect(job.getView().links).not.toBeNull();
	});
});

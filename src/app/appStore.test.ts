import type { AppEvent, JobDetail } from "../types/app";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeCheckResult, makeJobView } from "../../test/fixtures/appResults";
import { AppStore } from "./appStore";

let store: AppStore;

beforeEach(() => {
	store = new AppStore();
});

/** Make a line of a job's log. */
function makeLog(seq: number, jobId = "job1"): AppEvent {
	return { seq, type: "log", jobId, line: { at: "2026-01-02T03:04:05.000Z", level: "info", text: `line ${seq}` } };
}

/** Make an event about an address. */
function makeProblem(seq: number, url: string, status: "broken" | "ok" = "broken"): AppEvent {
	return { seq, type: "problem", jobId: "job1", result: { url, status, kind: "page", httpStatus: 404, problem: "" } };
}

function makeDetail(changes: Partial<JobDetail> = {}): JobDetail {
	return { job: makeJobView(), log: [], problems: [], result: null, seq: 10, ...changes };
}

const getIds = (): string[] => store.getState().jobs.map(({ id }) => id);
const getLines = (): string[] | undefined => store.getState().shown?.log.map(({ text }) => text);

describe("AppStore", () => {
	it("lists the newest job first, and replaces a job by its newer view", () => {
		const old = makeJobView({ id: "old", createdAt: "2026-01-01T00:00:00.000Z" });
		store.setJobs({ jobs: [old, makeJobView()], seq: 1 });
		expect(getIds()).toEqual(["job1", "old"]);
		store.applyEvent({ seq: 2, type: "job", job: { ...old, status: "failed" } });
		store.applyEvent({ seq: 3, type: "job", job: makeJobView({ id: "new" }) });
		expect(getIds()).toEqual(["new", "job1", "old"]);
		expect(store.findJob("old")?.status).toBe("failed");
	});

	it("keeps what is newer than a list that comes late, removals too", () => {
		store.setJobs({ jobs: [makeJobView({ id: "a" }), makeJobView({ id: "gone" })], seq: 1 });
		store.applyEvent({ seq: 5, type: "job", job: makeJobView({ id: "a", status: "finished" }) });
		store.applyEvent({ seq: 6, type: "removed", jobId: "b" });
		store.setJobs({ jobs: [makeJobView({ id: "a" }), makeJobView({ id: "b" })], seq: 4 });
		expect(getIds()).toEqual(["a"]);
		expect(store.findJob("a")?.status).toBe("finished");
	});

	it("holds back events until the details are there, and skips those that are in them", () => {
		store.setPlace({ kind: "job", id: "job1" });
		for (const seq of [9, 10, 11]) store.applyEvent(makeLog(seq));
		store.applyEvent(makeLog(12, "other"));
		expect(getLines()).toEqual([]);
		store.setDetail(makeDetail({ log: [{ at: "", level: "info", text: "line 10" }] }));
		store.applyEvent(makeLog(12));
		store.applyEvent(makeLog(12));
		expect(getLines()).toEqual(["line 10", "line 11", "line 12"]);
	});

	it("keeps a problem for each address, until the address works after all", () => {
		store.setPlace({ kind: "job", id: "job1" });
		store.setDetail(makeDetail());
		store.applyEvent(makeProblem(11, "/a"));
		store.applyEvent(makeProblem(12, "/a"));
		store.applyEvent(makeProblem(13, "/b"));
		store.applyEvent(makeProblem(14, "/a", "ok"));
		expect([...(store.getState().shown?.problems.keys() ?? [])]).toEqual(["/b"]);
	});

	it("takes in the result without reading the log anew", () => {
		store.setPlace({ kind: "job", id: "job1" });
		store.setDetail(makeDetail());
		store.applyEvent(makeLog(11));
		const result = makeCheckResult();
		store.setDetail(makeDetail({ result, seq: 11 }));
		store.setDetail(makeDetail({ job: makeJobView({ id: "other" }), result: null }));
		expect(store.getState().shown).toMatchObject({ result, logVersion: 1 });
		expect(getLines()).toEqual(["line 11"]);
	});

	it("draws once for many events, and keeps only the newest lines", () => {
		vi.useFakeTimers();
		try {
			const listener = vi.fn();
			store.setPlace({ kind: "job", id: "job1" });
			store.subscribe(listener);
			store.setDetail(makeDetail());
			for (let seq = 11; seq < 10_011; seq++) {
				store.applyEvent(makeLog(seq));
				store.applyEvent(makeProblem(seq, `/${seq}`));
			}
			vi.runAllTimers();
			expect(listener).toHaveBeenCalledTimes(1);
			const { log = [], droppedLines = 0 } = store.getState().shown ?? {};
			expect(log.length).toBeLessThanOrEqual(600);
			expect([droppedLines + log.length, log.at(-1)?.text]).toEqual([10_000, "line 10010"]);
		} finally {
			vi.useRealTimers();
		}
	});
});

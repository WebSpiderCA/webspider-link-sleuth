import type { AppEvent } from "../types/app";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeCheckResult, makeJobView, SAMPLE_INFO } from "../../test/fixtures/appResults";
import { ApiClient, ApiError } from "./apiClient";
import { AppActions } from "./appActions";
import { AppStore } from "./appStore";

let store: AppStore;
let client: ApiClient;
let actions: AppActions;
let hash: string;
const read = vi.fn<(path: string) => Promise<unknown>>();
const send = vi.fn<(path: string, body?: object) => Promise<unknown>>();
const setAddress = vi.fn((_data: unknown, _title: string, path?: string | URL | null) => {
	hash = String(path).slice(1);
});

beforeEach(async () => {
	hash = "";
	store = new AppStore();
	client = new ApiClient({ getItem: () => "secret", setItem: vi.fn(), removeItem: vi.fn() }, null);
	vi.spyOn(client, "read").mockImplementation(read.mockReset() as never);
	vi.spyOn(client, "send").mockImplementation(send.mockReset() as never);
	const location = {
		get hash() {
			return hash;
		},
	};
	actions = new AppActions(client, store, { location, history: { pushState: setAddress, replaceState: setAddress } });
	read.mockImplementation((path) => {
		if (path === "/api/info") return Promise.resolve(SAMPLE_INFO);
		if (path === "/api/jobs") return Promise.resolve({ jobs: [makeJobView()], seq: 3 });
		return Promise.resolve({ job: makeJobView(), log: [], problems: [], result: null, seq: 3 });
	});
	await actions.load();
});

const countDetails = (): number => read.mock.calls.filter(([path]) => path === "/api/jobs/job1").length;
const makeJobEvent = (changes: Parameters<typeof makeJobView>[0]): AppEvent => ({
	seq: 9,
	type: "job",
	job: makeJobView(changes),
});

describe("AppActions", () => {
	it("opens the place in the address, and the form for any other address", () => {
		hash = "#job=job1";
		actions.openAddress();
		expect(store.getState().place).toEqual({ kind: "job", id: "job1" });
		hash = "#job=../../x";
		actions.openAddress();
		expect(store.getState().place).toEqual({ kind: "start", basis: null });
	});

	it("asks for a job's details once, and again for its result", async () => {
		actions.openJob("job1");
		actions.loadMissing();
		await vi.waitFor(() => expect(store.getState().shown?.isLoaded).toBe(true));
		expect([hash, countDetails()]).toEqual(["#job=job1", 1]);
		actions.handleEvent(makeJobEvent({ progress: { found: 9, finished: 9, broken: 0, blocked: 0, pagesRead: 1 } }));
		expect(countDetails()).toBe(1);

		const job = makeJobView({ status: "finished", hasResult: true });
		read.mockResolvedValueOnce({ job, log: [], problems: [], result: makeCheckResult(), seq: 9 });
		actions.handleEvent({ seq: 9, type: "job", job });
		await vi.waitFor(() => expect(store.getState().shown?.result).not.toBeNull());
		expect(countDetails()).toBe(2);
	});

	it("reads everything anew when events were missed", async () => {
		actions.openJob("job1");
		await vi.waitFor(() => expect(store.getState().shown?.isLoaded).toBe(true));
		actions.handleEvent({ type: "reset", seq: 50 });
		await vi.waitFor(() => expect(store.getState().shown?.isLoaded).toBe(true));
		expect(countDetails()).toBe(2);
		expect(read.mock.calls.filter(([path]) => path === "/api/jobs")).toHaveLength(2);
	});

	it("goes to the job that took the place of the shown one, or else to the form", () => {
		actions.openJob("job1");
		actions.handleEvent(makeJobEvent({ id: "job2" }));
		actions.handleEvent({ seq: 10, type: "removed", jobId: "job1" });
		expect(store.getState().place).toEqual({ kind: "job", id: "job2" });
		actions.handleEvent({ seq: 11, type: "removed", jobId: "job2" });
		expect([store.getState().place.kind, hash]).toEqual(["start", ""]);
	});

	it("does a job again, or asks for the secrets it needs", async () => {
		send.mockResolvedValue({ job: makeJobView({ id: "job2" }) });
		const job = makeJobView({ mode: "mirror", hasResult: true });
		await actions.repeatJob(job);
		expect(send).toHaveBeenCalledWith("/api/jobs", {
			mode: "mirror",
			startUrls: job.startUrls,
			settings: job.settings,
			output: { job: "job1" },
		});
		expect(store.getState().place).toEqual({ kind: "job", id: "job2" });

		const secret = makeJobView({ secretSettings: { ...job.secretSettings, hasLogin: true } });
		await actions.repeatJob(secret);
		expect(send).toHaveBeenCalledTimes(1);
		expect(store.getState().place).toEqual({ kind: "start", basis: secret });
	});

	it("shows what went wrong with a button, until the next one", async () => {
		send.mockRejectedValueOnce(new ApiError("not-available", "There is no file manager."));
		await actions.openFolder("job1");
		expect(store.getState().actionError).toBe("There is no file manager.");
		send.mockResolvedValueOnce({});
		await actions.cancelJob("job1");
		expect(store.getState().actionError).toBe("");
	});
});

import type { TestApp } from "../../test/fixtures/appClient";
import type { AppErrorReply, AppInfo, JobList, JobRequest, JobView } from "../types/app";

import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startTestApp } from "../../test/fixtures/appClient";
import { FakeJobs } from "../../test/fixtures/fakeJobs";

const CHECK: JobRequest = { mode: "check", startUrls: ["https://site.test/"] };

let dir: string;
let work: FakeJobs;
let app: TestApp;
const pickFolder = vi.fn<() => Promise<string | null>>();
const openFolder = vi.fn<(folder: string) => Promise<void>>();

beforeEach(async () => {
	vi.resetAllMocks();
	dir = await mkdtemp(join(tmpdir(), "webspider-api-"));
	work = new FakeJobs();
	app = await startTestApp(dir, { runJob: work.getRunner(), pickFolder, openFolder });
});

afterEach(async () => {
	await app.getApp().stop();
	await rm(dir, { recursive: true, force: true });
});

/** Send a command that is refused, and get the status and code. */
async function refuse(path: string, body?: unknown): Promise<string> {
	const { status, value } = await app.send(path, body);
	return `${status} ${(value as AppErrorReply).error.code}`;
}

describe("the app's API", () => {
	it("gives the secret for a start code, once", async () => {
		const address = app.getApp().createStartAddress();
		const code = /#start=(.+)$/.exec(address)?.[1];
		expect(address).not.toContain(app.getApp().secret);

		expect((await app.send("/api/session", { code })).value).toEqual({ secret: app.getApp().secret });
		for (const body of [{ code }, { code: "x" }, { code: 1 }, {}]) {
			expect(await refuse("/api/session", body)).toBe("403 bad-code");
		}
	});

	it("tells what the forms need, without a path of a program", async () => {
		const info = await app.read<AppInfo>("/api/info");
		expect(info).toMatchObject({
			name: "WebSpider Link Sleuth",
			places: [{ id: "base" }],
			canPickFolder: true,
			defaults: { check: { depth: null, browser: "auto" }, mirror: { depth: 5 } },
			limits: { numbers: { concurrency: { min: 1 }, maxFileBytes: { min: 1 } }, startUrls: 20, runningJobs: 2 },
		});
		expect(info.defaults.check).not.toHaveProperty("headers");
		expect(info.browsers.length).toBeGreaterThan(0);
		for (const browser of info.browsers) expect(Object.keys(browser)).toEqual(["id", "name"]);
	});

	it("starts, lists, shows, cancels and removes a job", async () => {
		const { id } = await app.startJob(CHECK);
		expect(await app.read<JobList>("/api/jobs")).toMatchObject({ jobs: [{ id, status: "running" }] });
		expect(await refuse(`/api/jobs/${id}/remove`)).toBe("409 wrong-status");

		const { status, value } = await app.send(`/api/jobs/${id}/cancel`);
		expect([status, (value as { job: JobView }).job.status]).toEqual([200, "stopping"]);
		expect((await app.waitForEnd(id)).job).toMatchObject({ status: "cancelled", hasResult: true });
		expect(await refuse(`/api/jobs/${id}/cancel`)).toBe("409 wrong-status");

		expect(await app.send(`/api/jobs/${id}/remove`)).toEqual({ status: 200, value: {} });
		expect(await refuse(`/api/jobs/${id}/remove`)).toBe("404 not-found");
		expect(await app.read<JobList>("/api/jobs")).toMatchObject({ jobs: [] });
	});

	it("says what is wrong with a request, and starts nothing", async () => {
		const { status, value } = await app.send("/api/jobs", { ...CHECK, settings: { depth: -1 } });
		expect(status).toBe(400);
		expect(value).toMatchObject({ error: { code: "bad-setting", field: "settings.depth" } });
		expect(await refuse("/api/jobs", { ...CHECK, output: { place: "base", name: "../x" } })).toBe("400 bad-folder");
		await app.startJob({ ...CHECK, output: { place: "base", name: "a" } });
		expect(await refuse("/api/jobs", { ...CHECK, output: { place: "base", name: "a" } })).toBe("409 folder-in-use");
		expect(work.getRuns()).toHaveLength(1);
	});

	it("opens the folder of a job, and none that a request names", async () => {
		const { id, folder } = await app.startJob(CHECK);
		expect((await app.send(`/api/jobs/${id}/open-folder`)).status).toBe(200);
		expect(openFolder).toHaveBeenCalledExactlyOnceWith(folder);
		expect(await refuse(`/api/jobs/${id}/open-folder`, { folder: "C:\\Windows" })).toBe("400 bad-request");
		expect(await refuse("/api/jobs/0/open-folder")).toBe("404 not-found");
		expect(openFolder).toHaveBeenCalledOnce();
	});

	it("makes a folder that the user picked a place for jobs", async () => {
		await mkdir(join(dir, "picked"));
		let close: (path: string | null) => void = () => {};
		pickFolder.mockImplementation(() => new Promise((resolve) => (close = resolve)));
		const picking = app.send("/api/places/pick");
		await vi.waitFor(() => expect(pickFolder).toHaveBeenCalled());
		expect(await refuse("/api/places/pick")).toBe("409 picker-open");
		close(join(dir, "picked"));
		const { place } = (await picking).value as { place: { id: string; path: string } };
		expect(place.path).toMatch(/picked$/);

		const { folder } = await app.startJob({ ...CHECK, output: { place: place.id } });
		expect(folder).toBe(place.path);
		expect(await refuse("/api/places/pick", { path: dir })).toBe("400 bad-request");

		pickFolder.mockResolvedValue(null);
		expect((await app.send("/api/places/pick")).value).toEqual({ place: null });
		pickFolder.mockRejectedValue(new Error(`No window for ${dir}`));
		expect(await refuse("/api/places/pick")).toBe("500 server-error");
		pickFolder.mockResolvedValue(null);
		expect((await app.send("/api/places/pick")).status).toBe(200);
	});

	it("has no folder picker outside the desktop app", async () => {
		const other = await startTestApp(join(dir, "other"), { runJob: work.getRunner() });
		expect(await other.read<AppInfo>("/api/info")).toMatchObject({ canPickFolder: false });
		const { status, value } = await other.send("/api/places/pick");
		expect([status, value]).toMatchObject([409, { error: { code: "not-available" } }]);
		await other.getApp().stop();
	});

	it("streams what happens from where the page was, and says goodbye", async () => {
		const { seq } = await app.read<JobList>("/api/jobs");
		const { id } = await app.startJob(CHECK);
		const { extras } = work.getRuns()[0];
		extras.onEvent({ type: "phase", phase: "crawling" });
		const first = await app.readEvents(seq, (event) => event.type === "job" && event.job.phase === "crawling");
		const last = first.at(-1);
		extras.logger.info("One more line.");

		const after = last && "seq" in last ? last.seq : -1;
		const isLast = vi.fn(() => false);
		const reading = app.readEvents(after, isLast);
		await vi.waitFor(() => expect(isLast).toHaveBeenCalled());
		await app.getApp().stop();
		const events = await reading;

		expect(first.map((event) => (event.type === "job" ? event.job.status : event.type))).toEqual([
			"queued",
			"running",
			"running",
		]);
		expect(events[0]).toMatchObject({ seq: after + 1, type: "log", jobId: id, line: { text: "One more line." } });
		expect(events.map((event) => (event.type === "job" ? event.job.status : event.type))).toEqual([
			"log",
			"stopping",
			"cancelled",
			"end",
		]);
	});

	it("wants to know where a stream starts", async () => {
		for (const query of ["", "?after=", "?after=-1", "?after=x", "?after=1e3"]) {
			await expect(app.read(`/api/events${query}`)).rejects.toThrow("400");
		}
	});

	it("never gives a secret of a job away, in a reply, an event, the log or on the disk", async () => {
		const secrets = ["hidden-user", "hidden-pass", "hidden-agent", "hidden-header", "hidden-cookie"];
		const [user, pass, userAgent, header, cookie] = secrets;
		const { id } = await app.startJob({
			mode: "check",
			startUrls: [`https://${user}:${pass}@site.test/`],
			settings: { userAgent, headers: [{ name: "X-A", value: header }], cookies: [{ name: "c", value: cookie }] },
		});
		const [{ plan, extras, fail }] = work.getRuns();
		expect(JSON.stringify(plan.options)).toContain(pass);
		extras.logger.warn(`WARN: ${pass} ${userAgent} ${header} ${cookie}`);
		extras.onEvent({
			...{ type: "result", url: "https://site.test/", status: "broken", kind: "page", httpStatus: null },
			problem: `Can't send ${header}`,
		});
		fail(new Error(`Can't send ${cookie}`));
		const detail = await app.waitForEnd(id);
		const events = await app.readEvents(0, (event) => event.type === "job" && event.job.endedAt !== null);
		await app.getApp().stop();
		const saved = await readFile(join(dir, ".webspider-app", "jobs", `${id}.json`), "utf8");

		const everything = JSON.stringify([detail, events, app.getLog(), saved]);
		for (const secret of secrets) expect(everything).not.toContain(secret);
		expect(detail.job).toMatchObject({
			error: "Can't send <SECRET>",
			secretSettings: { hasUserAgent: true, headerNames: ["x-a"], cookieNames: ["c"], hasLogin: true },
		});
	});
});

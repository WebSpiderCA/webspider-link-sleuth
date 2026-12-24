import type { CheckResult, JobDetail, JobRequest, MirrorResult } from "../../src/types/app";
import type { BrowserSession } from "../../src/types/browser";
import type { TestApp } from "../fixtures/appClient";
import type { FixtureSite } from "../fixtures/fixtureSite";
import type { Browser, Page } from "playwright-core";

import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { BrowserClient } from "../../src/lib/browserClient";
import { getBrowserPath } from "../../src/lib/browserFinder";
import { startTestApp } from "../fixtures/appClient";
import { startFixtureSite } from "../fixtures/fixtureSite";
import { listFiles } from "../fixtures/mirrorRun";
import { addSamplePages, makePage } from "../fixtures/sampleSite";

/** A website of somebody else, whose name leads to this computer: what an attacker would set up (DNS rebinding). */
const EVIL_HOST = "evil.test";
/** Longer than a test waits: what such a page answers never matters. */
const NEVER_MS = 120_000;

let browser: Browser;
let site: FixtureSite;
let dir: string;
let app: TestApp;
/** The browsers that jobs started. */
let sessions: BrowserSession[];

beforeAll(async () => {
	browser = await chromium.launch({
		executablePath: getBrowserPath("auto"),
		args: [`--host-resolver-rules=MAP ${EVIL_HOST} 127.0.0.1`],
	});
});

afterAll(async () => {
	await browser.close();
});

beforeEach(async () => {
	site = await startFixtureSite();
	addSamplePages(site);
	dir = await mkdtemp(join(tmpdir(), "webspider-app-"));
	app = await startTestApp(dir);
	sessions = [];
	const launch = BrowserClient.prototype.launch;
	vi.spyOn(BrowserClient.prototype, "launch").mockImplementation(async function (this: BrowserClient, options) {
		const session = await launch.call(this, options);
		sessions.push(session);
		return session;
	});
});

afterEach(async () => {
	vi.restoreAllMocks();
	await Promise.all(browser.contexts().map((context) => context.close()));
	await app.getApp().stop();
	await site.close();
	await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** Make a job for the fixture site, without a delay between requests. */
function makeJob(mode: JobRequest["mode"], path = "/", settings: Record<string, unknown> = {}): JobRequest {
	return { mode, startUrls: [site.getUrl(path)], settings: { delayMs: 0, ...settings } } as JobRequest;
}

/** Open an address in a new window of the user's browser. */
async function open(address: string): Promise<Page> {
	const page = await (await browser.newContext()).newPage();
	await page.goto(address);
	return page;
}

/** Open the app as its user does, and wait until it is connected. */
async function openApp(): Promise<Page> {
	const page = await open(app.getApp().createStartAddress());
	await page.getByText("The app is running.").waitFor();
	return page;
}

/** Add pages that never answer, so that a job goes on until it is cancelled. */
function addEndlessPages(): void {
	site.add("/endless", makePage("Endless", '<a href="/good.html">Good</a> <a href="/never.html">Never</a>'));
	site.add("/good.html", makePage("Good", ""));
	site.add("/never.html", { delayMs: NEVER_MS, body: "" });
}

/** Start a job that goes on, and wait until it has read a page. */
async function startEndlessJob(mode: JobRequest["mode"]): Promise<string> {
	addEndlessPages();
	const { id } = await app.startJob(makeJob(mode, "/endless", { timeoutMs: NEVER_MS }));
	await app.waitForJob(id, ({ progress }) => progress.finished > 1);
	return id;
}

describe("the app", () => {
	it("checks a whole site, tells how it goes, and shows the report on another origin", async () => {
		const { id } = await app.startJob(makeJob("check"));
		const events = await app.readEvents(0, (event) => event.type === "job" && event.job.hasResult);
		const { job, result, log } = await app.getJob(id);

		expect(job).toMatchObject({ status: "finished", error: null, progress: { broken: 4 } });
		expect((result as CheckResult).broken.items.map(({ url }) => url.replace(site.getUrl(""), ""))).toEqual([
			"/dropped",
			"/error",
			"/img/missing.png",
			"/missing.html",
		]);
		expect((result as CheckResult).partialReasons).toEqual([]);
		expect(log.at(-1)?.text).toMatch(/^Checked \d+ addresses/);
		const phases = events.flatMap((event) => (event.type === "job" ? [event.job.phase] : []));
		expect([...new Set(phases)]).toEqual([null, "starting", "crawling", "writing"]);
		const problems = events.filter((event) => event.type === "problem");
		expect(problems.map((event) => event.type === "problem" && event.result.url)).toContain(site.getUrl("/error"));

		const page = await open(job.links?.main ?? "");
		await page.getByText("/img/missing.png").first().waitFor();
		expect(await page.evaluate(() => location.origin)).not.toBe(app.getApp().address);
		const download = page.waitForEvent("download");
		const csv = job.links?.files.find(({ name }) => name === "urls.csv")?.url ?? "";
		await page.goto(csv).catch(() => {
			/* It is saved, so the page doesn't change. */
		});
		expect((await download).suggestedFilename()).toBe("urls.csv");
		expect(sessions.map((session) => session.isRunning())).toEqual([false]);
	});

	it("mirrors a whole site and shows the copy, while another job runs", async () => {
		const other = await startEndlessJob("check");
		const { id } = await app.startJob(makeJob("mirror"));
		const { job, result } = await app.waitForEnd(id);

		expect(job).toMatchObject({ status: "finished", hasResult: true });
		expect((result as MirrorResult).pages.total).toBeGreaterThan(10);
		expect((await app.getJob(other)).job.status).toBe("running");

		site.clearRequests();
		const page = await open(job.links?.main ?? "");
		expect(await page.title()).toBe("Sample home");
		expect(await page.evaluate(() => document.querySelector("img")?.naturalWidth)).toBe(1);
		expect(await page.evaluate(() => getComputedStyle(document.body).backgroundImage)).toContain("page-background");
		await page.getByRole("link", { name: "About" }).click();
		await page.waitForURL(/about\.html$/);
		expect(await page.title()).toBe("About");
		// All of it came from the copy, but for the picture that isn't there.
		expect(site.getRequests().filter(({ path }) => !["/img/missing.png", "/never.html"].includes(path))).toEqual([]);
	});

	it("cancels a job, and keeps what it found", async () => {
		const id = await startEndlessJob("check");
		await app.send(`/api/jobs/${id}/cancel`);
		const { job, result } = await app.waitForEnd(id);

		expect(job).toMatchObject({ status: "cancelled", hasResult: true, error: null });
		expect((result as CheckResult).partialReasons[0]).toContain("cancelled");
		expect(existsSync(join(job.folder, "report.html"))).toBe(true);
		expect(sessions.map((session) => session.isRunning())).toEqual([false]);
		// It is still there to do the next one.
		expect((await app.startJob(makeJob("check", "/about.html", { depth: 0 }))).status).toBe("running");
	});

	it("survives a job whose browser dies, and one that can't start", async () => {
		const id = await startEndlessJob("check");
		await sessions[0].context.browser()?.close();
		expect((await app.waitForEnd(id)).job).toMatchObject({ status: "failed", hasResult: true });

		vi.mocked(BrowserClient.prototype.launch).mockRejectedValueOnce(new Error("The browser didn't start."));
		const second = await app.startJob(makeJob("mirror"));
		expect((await app.waitForEnd(second.id)).job).toMatchObject({
			status: "failed",
			hasResult: false,
			error: "The browser didn't start.",
			links: null,
		});
		const third = await app.startJob(makeJob("check", "/about.html", { depth: 0 }));
		expect((await app.waitForEnd(third.id)).job.status).toBe("finished");
	});

	it("ends its jobs when it closes: results are written, no browser is left, and the next session has them", async () => {
		const ids = [await startEndlessJob("check"), await startEndlessJob("mirror")];
		await app.getApp().stop();

		expect(sessions.map((session) => session.isRunning())).toEqual([false, false]);
		const files = await listFiles(dir);
		expect(files.filter((name) => /\/(report\.html|mirror\.json)$/.test(name))).toHaveLength(2);

		app = await startTestApp(dir);
		const jobs = await Promise.all(ids.map((id) => app.getJob(id)));
		expect(jobs.map(({ job }) => [job.status, job.hasResult])).toEqual([
			["cancelled", true],
			["cancelled", true],
		]);
		const page = await open(jobs[1].job.links?.main ?? "");
		expect(await page.title()).toBe("Endless");
	});

	it("connects its page without the secret in an address, and finds the jobs again after a reload", async () => {
		const page = await openApp();
		const id = await startEndlessJob("check");
		const { address } = app.getApp();
		const secret = app.getSecret();
		const readJobs = (): Promise<{ status: number; ids: string[]; seq: number }> =>
			page.evaluate(async () => {
				const headers = { Authorization: `Bearer ${sessionStorage.getItem("webspider-secret") ?? ""}` };
				const reply = await fetch("/api/jobs", { headers });
				const { jobs, seq } = (await reply.json()) as { jobs: { id: string }[]; seq: number };
				return { status: reply.status, ids: jobs.map((job) => job.id), seq };
			});
		expect(page.url()).toBe(`${address}/`);

		await page.reload();
		await page.getByText("Jobs: 1.").waitFor();
		const { status, ids, seq } = await readJobs();
		expect([status, ids]).toEqual([200, [id]]);
		// The stream goes on from there.
		await app.send(`/api/jobs/${id}/cancel`);
		const events = await app.readEvents(seq, (event) => event.type === "job" && event.job.endedAt !== null);
		expect("seq" in events[0] && events[0].seq).toBe(seq + 1);

		const kept = await page.evaluate(() => [document.documentElement.outerHTML, document.cookie, location.href]);
		expect(kept.join()).not.toContain(secret);
		// Another tab doesn't have it.
		const second = await page.context().newPage();
		await second.goto(address);
		await second.getByText("isn't connected").waitFor();
	});

	it("can't be used by another website, whatever it tries and even when it knows the secret", async () => {
		const { address } = app.getApp();
		const secret = app.getSecret();
		const { port } = new URL(address);
		const { port: sitePort } = new URL(site.getUrl("/"));
		site.add("/attack", makePage("Attack", ""));
		const body = JSON.stringify(makeJob("check"));
		// By another name, by a name that looks like ours, and by the app's own port under the attacker's name.
		const origins = [`http://${EVIL_HOST}:${sitePort}/attack`, site.getUrl("/attack"), `http://${EVIL_HOST}:${port}/`];
		for (const origin of origins) {
			const page = await open(origin);
			const results = await page.evaluate(attack, { address, secret, body, ownAddress: `http://evil.test:${port}` });
			expect([origin, results]).toEqual([origin, results.map(() => "refused")]);
			expect(results).toHaveLength(10);
		}
		expect(await app.read("/api/jobs")).toMatchObject({ jobs: [] });
		expect(sessions).toHaveLength(0);
	});

	it("can't be reached from a mirrored site, and neither can other jobs' results", async () => {
		const report = await app.startJob(makeJob("check", "/about.html", { depth: 0 }));
		const reportAddress = (await app.waitForEnd(report.id)).job.links?.main ?? "";
		const { address } = app.getApp();
		const secret = app.getSecret();
		const body = JSON.stringify(makeJob("check"));
		site.add("/hostile.html", makePage("Hostile", "<script>window.isAlive = true</script>"));
		const { id } = await app.startJob(makeJob("mirror", "/hostile.html"));
		const page = await open((await app.waitForEnd(id)).job.links?.main ?? "");

		// Its scripts run, so they are what tries.
		expect(await page.evaluate(() => (window as unknown as { isAlive: boolean }).isAlive)).toBe(true);
		const results = await page.evaluate(attack, { address, secret, body, ownAddress: reportAddress });
		expect(results).toEqual(results.map(() => "refused"));

		// Neither side sees the other's cookies, also not when they are meant for every name on this computer.
		await page.evaluate(() => {
			for (const scope of ["", "; domain=localhost", "; domain=.localhost"]) document.cookie = `big=1; path=/${scope}`;
		});
		const other = await page.context().newPage();
		for (const target of [address, reportAddress]) {
			await other.goto(target);
			expect(await other.evaluate(() => document.cookie)).toBe("");
		}
		expect((await app.read<{ jobs: unknown[] }>("/api/jobs")).jobs).toHaveLength(2);
	});

	it("shows a result to nobody who has its address but the user", async () => {
		const { id } = await app.startJob(makeJob("mirror", "/"));
		const copy = await open((await app.waitForEnd(id)).job.links?.main ?? "");
		const picture = await copy.evaluate(() => document.querySelector("img")?.src ?? "");
		site.add("/thief", makePage("Thief", ""));

		const thief = await open(site.getUrl("/thief"));
		const load = (url: string): Promise<string> =>
			new Promise((resolve) => {
				const image = new Image();
				image.onload = () => resolve("loaded");
				image.onerror = () => resolve("refused");
				image.src = url;
			});
		expect(await copy.evaluate(load, picture)).toBe("loaded");
		expect(await thief.evaluate(load, picture)).toBe("refused");
	});

	it("shows a second mirror into the same folder in place of the first", async () => {
		site.add("/small", makePage("First", ""));
		const output = { place: "base", name: "small" };
		const first = await app.startJob({ ...makeJob("mirror", "/small"), output } as JobRequest);
		await app.waitForEnd(first.id);
		site.add("/small", makePage("Second", ""));
		const second = await app.startJob({ ...makeJob("mirror", "/small"), output: { job: first.id } } as JobRequest);
		const { job } = await app.waitForEnd(second.id);

		expect(await (await open(job.links?.main ?? "")).title()).toBe("Second");
		const list = await app.read<{ jobs: JobDetail["job"][] }>("/api/jobs");
		await vi.waitFor(async () =>
			expect((await app.read<{ jobs: JobDetail["job"][] }>("/api/jobs")).jobs.map(({ id }) => id)).toEqual([second.id]),
		);
		expect(list.jobs[0].folder).toBe(job.folder);
		expect(await readFile(join(job.folder, "mirror.json"), "utf8")).toContain('"finished"');
	});
});

/** What the attack needs. */
type Attack = { address: string; secret: string; body: string; ownAddress: string };

/**
 * Try to use the app from another website. Runs in the page, so it can use nothing outside itself.
 * @param target The app, and what the attacker would like to know
 * @return A promise that resolves to what came of each try: "refused", or what it got
 */
async function attack({ address, secret, body, ownAddress }: Attack): Promise<string[]> {
	const jobs = `${address}/api/jobs`;
	const json = { "Content-Type": "application/json", Authorization: `Bearer ${secret}` };
	/** Ask, and say what can be read of the answer. */
	const ask = async (url: string, options: RequestInit = {}): Promise<string> => {
		try {
			const reply = await fetch(url, options);
			// Without CORS, the answer can't be read. The job must still not have started: the test looks.
			return reply.type === "opaque" || reply.status === 403 ? "refused" : `${reply.status} ${await reply.text()}`;
		} catch {
			return "refused";
		}
	};
	/** Load something as a part of this page. */
	const load = (tag: "script" | "iframe" | "img", url: string): Promise<string> =>
		new Promise((resolve) => {
			const element = document.createElement(tag);
			element.onerror = () => resolve("refused");
			element.onload = () => {
				// A frame says that it is loaded when its content was refused too.
				const isRefused = tag === "iframe" && !(element as HTMLIFrameElement).contentDocument?.body.innerHTML;
				resolve(isRefused ? "refused" : "loaded");
			};
			element.src = url;
			document.body.append(element);
		});
	return [
		await ask(jobs, { method: "POST", headers: json, body }),
		await ask(jobs, { method: "POST", mode: "no-cors", headers: { "Content-Type": "text/plain" }, body }),
		await ask(jobs, { method: "POST", mode: "no-cors", body: new URLSearchParams({ mode: "check" }) }),
		await ask(jobs, { headers: json }),
		await ask(address),
		await ask(ownAddress),
		await ask(`${ownAddress}/api/jobs`, { method: "POST", headers: json, body }),
		await load("script", `${address}/app.js`),
		await load("img", `${address}/favicon.ico`),
		await load("iframe", address),
	];
}

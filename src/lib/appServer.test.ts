import type { TestApp } from "../../test/fixtures/appClient";
import type { AppErrorReply } from "../types/app";

import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ask, startTestApp } from "../../test/fixtures/appClient";
import { FakeJobs } from "../../test/fixtures/fakeJobs";
import { StartPage } from "./startPage";

// These attack the server over a connection. A real Chrome does it from another website in test/e2e/app.test.ts.

const CHECK = JSON.stringify({ mode: "check", startUrls: ["https://site.test/"] });
const READS = ["/api/info", "/api/jobs", "/api/jobs/0", "/api/events?after=0", "/api/nothing"];
const COMMANDS = [
	"/api/jobs",
	"/api/jobs/0/cancel",
	"/api/jobs/0/remove",
	"/api/jobs/0/open-folder",
	"/api/places/pick",
];

let dir: string;
let work: FakeJobs;
let app: TestApp;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "webspider-server-"));
	work = new FakeJobs();
	app = await startTestApp(dir, { runJob: work.getRunner() });
});

afterEach(async () => {
	await app.getApp().stop();
	await rm(dir, { recursive: true, force: true });
	vi.restoreAllMocks();
});

/** Send a job as the page does, with some headers changed, and get the status and the error's code. */
async function sendJob(headers: Record<string, string | string[] | undefined>, body = CHECK): Promise<string> {
	const reply = await ask(app.getApp().address, "/api/jobs", {
		method: "POST",
		headers: { ...app.getHeaders(), "Content-Length": String(Buffer.byteLength(body)), ...headers },
		body,
	});
	return reply.status === 201 ? "201" : `${reply.status} ${(JSON.parse(reply.text) as AppErrorReply).error.code}`;
}

/**
 * Send raw text, and leave the connection open.
 * @param text What to send
 * @return What came back before the server ended the connection, and how long that took
 */
async function talk(text: string): Promise<{ reply: string; durationMs: number }> {
	const startedMs = performance.now();
	const socket = connect(Number(new URL(app.getApp().address).port), "127.0.0.1", () => socket.write(text));
	let reply = "";
	socket.on("data", (piece: Buffer) => (reply += piece.toString()));
	await new Promise<void>((resolve) => socket.once("close", () => resolve()).once("error", () => resolve()));
	return { reply, durationMs: performance.now() - startedMs };
}

/** Write the start of a command by hand. */
function makeCommandHead(...lines: string[]): string {
	const { host, origin } = new URL(app.getApp().address);
	const own = [`Host: ${host}`, `Origin: ${origin}`, `Authorization: Bearer ${app.getSecret()}`];
	return ["POST /api/jobs HTTP/1.1", ...own, "Content-Type: application/json", ...lines, "", ""].join("\r\n");
}

describe("the app's server", () => {
	it("wants the secret for everything but the session's start", async () => {
		const { address } = app.getApp();
		const secret = app.getSecret();
		for (const Authorization of [undefined, "Bearer x", `Bearer ${secret}x`, `Basic ${secret}`, secret, "Bearer "]) {
			expect(await sendJob({ Authorization })).toBe("401 no-session");
		}
		for (const path of READS) {
			for (const suffix of ["", `${path.includes("?") ? "&" : "?"}secret=${secret}`]) {
				expect((await ask(address, path + suffix)).status).toBe(401);
			}
			expect((await ask(address, path, { headers: { Cookie: `secret=${secret}` } })).status).toBe(401);
		}
		for (const path of COMMANDS) {
			const headers = { ...app.getHeaders(), Authorization: undefined };
			expect((await ask(address, path, { method: "POST", headers, body: "{}" })).status).toBe(401);
		}
		expect(work.getRuns()).toHaveLength(0);
	});

	it("answers only its own name, so that no other name can be made to lead here (DNS rebinding)", async () => {
		const { port } = new URL(app.getApp().address);
		for (const Host of [`evil.test:${port}`, `localhost:${port}`, `[::1]:${port}`, "127.0.0.1"]) {
			const status = await sendJob({ Host });
			expect(status).toMatch(/^4/);
			const page = await ask(app.getApp().address, "/", { headers: { Host } });
			expect(page.status).toBeGreaterThanOrEqual(400);
			expect(page.text).not.toContain("<html");
		}
		const own = `Host: 127.0.0.1:${port}`;
		for (const hosts of ["", `${own}\r\nHost: evil.test\r\n`, `Host: evil.test\r\n${own}\r\n`]) {
			const { reply } = await talk(`GET / HTTP/1.1\r\nConnection: close\r\n${hosts}\r\n`);
			expect(reply).toMatch(/^HTTP\/1\.1 400 /);
		}
		expect((await talk(`GET http://evil.test/ HTTP/1.1\r\nConnection: close\r\n${own}\r\n\r\n`)).reply).toMatch(
			/ 400 /,
		);
		expect(work.getRuns()).toHaveLength(0);
	});

	it("takes no command from another website, even with the secret", async () => {
		const { port } = new URL(app.getApp().address);
		for (const Origin of ["http://evil.test", "null", `http://localhost:${port}`, "http://127.0.0.1:1", undefined]) {
			expect(await sendJob({ Origin })).toBe("403 forbidden");
		}
		for (const site of ["cross-site", "same-site"]) {
			expect(await sendJob({ "Sec-Fetch-Site": site })).toBe("403 forbidden");
		}
		expect(work.getRuns()).toHaveLength(0);
	});

	it("tells no other website that it may ask", async () => {
		const headers = {
			Origin: "http://evil.test",
			"Access-Control-Request-Method": "POST",
			"Access-Control-Request-Headers": "authorization,content-type",
		};
		for (const path of ["/", ...READS]) {
			for (const method of ["OPTIONS", "GET"]) {
				const reply = await ask(app.getApp().address, path, { method, headers });
				expect(reply.status).toBe(403);
				expect(Object.keys(reply.headers).filter((name) => name.startsWith("access-control"))).toEqual([]);
			}
		}
		const own = await ask(app.getApp().address, "/api/info", { method: "OPTIONS", headers: app.getHeaders() });
		expect(own.status).toBe(405);
	});

	it("takes only JSON, which a form on another website can't send", async () => {
		for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data", undefined]) {
			expect(await sendJob({ "Content-Type": type })).toBe("415 wrong-type");
		}
		for (const body of ["", "{", "[]", '"x"']) expect(await sendJob({}, body)).toBe("400 bad-request");
		expect(await sendJob({}, " ".repeat(256 * 1024 - CHECK.length) + CHECK)).toBe("201");
	});

	it("refuses a body that is too long, or of no known length, without reading it", async () => {
		const long = await talk(makeCommandHead("Content-Length: 262145"));
		expect(long.reply).toMatch(/^HTTP\/1\.1 413 [^]*Connection: close/);
		const unknown = await talk(`${makeCommandHead("Transfer-Encoding: chunked")}5\r\n{"mod`);
		expect(unknown.reply).toMatch(/^HTTP\/1\.1 400 [^]*Connection: close/);
		for (const { durationMs } of [long, unknown]) expect(durationMs).toBeLessThan(5000);
		expect(work.getRuns()).toHaveLength(0);
	});

	it("doesn't read a body that nobody asked for", async () => {
		const { host } = new URL(app.getApp().address);
		const { reply, durationMs } = await talk(`GET / HTTP/1.1\r\nHost: ${host}\r\nContent-Length: 1000000000\r\n\r\nx`);
		expect(reply).toMatch(/^HTTP\/1\.1 200 [^]*Connection: close/);
		expect(durationMs).toBeLessThan(3000);
	});

	it("ends a stream's connection with it when a body came along that nobody asked for", async () => {
		const { host } = new URL(app.getApp().address);
		const own = `Host: ${host}\r\nAuthorization: Bearer ${app.getSecret()}`;
		const talking = talk(`GET /api/events?after=0 HTTP/1.1\r\n${own}\r\nContent-Length: 1000\r\n\r\nx`);
		await app.startJob({ mode: "check", startUrls: ["https://site.test/"] });
		await app.getApp().stop();
		expect((await talking).reply).toMatch(/^HTTP\/1\.1 200 [^]*Connection: close[^]*"type":"end"/);
	});

	it("doesn't wait for a request that never comes, or only in part", { timeout: 30_000 }, async () => {
		const [body, headers, nothing] = await Promise.all([
			talk(`${makeCommandHead("Content-Length: 100")}{`),
			talk("GET / HTTP/1.1\r\nHost: 127"),
			talk(""),
		]);
		for (const { reply } of [body, headers]) expect(reply).toMatch(/^HTTP\/1\.1 408 /);
		for (const { durationMs } of [body, headers, nothing]) expect(durationMs).toBeLessThan(20_000);
	});

	it("keeps no connection open for a request that it refuses", async () => {
		const { host } = new URL(app.getApp().address);
		const refused = [
			`Host: ${host}\r\nOrigin: http://evil.test`,
			"Host: evil.test",
			`Host: ${host}\r\nX: ${"x".repeat(20_000)}`,
		];
		for (const headers of refused) {
			const { reply, durationMs } = await talk(`GET /api/jobs HTTP/1.1\r\n${headers}\r\n\r\n`);
			expect(reply).toMatch(/^HTTP\/1\.1 4\d\d [^]*Connection: close/);
			// Node keeps one that is allowed for five seconds.
			expect(durationMs).toBeLessThan(3000);
		}
	});

	it("sends its page with strict rules, and nothing that isn't the page's", async () => {
		const { address } = app.getApp();
		const secret = app.getSecret();
		const page = await ask(address, "/", { headers: { "Sec-Fetch-Site": "cross-site" } });
		expect(page.status).toBe(200);
		expect(page.text).not.toContain(secret);
		expect(page.headers).toMatchObject({
			"content-type": "text/html; charset=utf-8",
			"x-content-type-options": "nosniff",
			"x-frame-options": "DENY",
			"referrer-policy": "no-referrer",
			"cache-control": "no-store",
			"cross-origin-opener-policy": "same-origin",
			"cross-origin-resource-policy": "same-origin",
		});
		const policy = page.headers["content-security-policy"];
		for (const rule of ["default-src 'none'", "script-src 'self'", "frame-ancestors 'none'", "trusted-types 'none'"]) {
			expect(policy).toContain(rule);
		}
		expect(policy).not.toContain("unsafe");

		expect((await ask(address, "/favicon.ico")).headers["content-type"]).toBe("image/x-icon");
		expect((await ask(address, "/app.js", { headers: { "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
		await writeFile(join(dir, "report.html"), "x");
		for (const path of ["/assets/../package.json", "/assets/%2e%2e/package.json", "/report.html", "/assets/", "/x"]) {
			expect((await ask(address, path)).status).toBe(404);
		}
		expect((await ask(address, "/", { method: "POST", headers: app.getHeaders(), body: "{}" })).status).toBe(405);
	});

	it("keeps its secret and its codes out of the log and off the disk", async () => {
		const secret = app.getSecret();
		const code = app.getApp().createStartAddress().split("=")[1];
		await ask(app.getApp().address, `/x?secret=${secret}`);
		await app.send("/api/session", { code });
		await app.startJob({ mode: "check", startUrls: ["https://site.test/?key=1"] });
		await app.getApp().stop();

		const log = app.getLog().join("\n");
		for (const text of [secret, code, "site.test"]) expect(log).not.toContain(text);
		expect(app.getLog().length).toBeGreaterThan(1);
	});

	it("doesn't tell the page what went wrong inside, and goes on", async () => {
		const broken = await startTestApp(join(dir, "other"), {
			openFolder: () => Promise.reject(new Error("at /home/someone/app.js")),
			runJob: work.getRunner(),
		});
		const { id } = await broken.startJob({ mode: "check", startUrls: ["https://site.test/"] });
		const { status, value } = await broken.send(`/api/jobs/${id}/open-folder`);
		expect(status).toBe(500);
		expect(JSON.stringify(value)).not.toContain("someone");
		expect(broken.getLog().join()).toContain("at /home/someone/app.js");
		expect((await broken.getJob(id)).job.status).toBe("running");
		await broken.getApp().stop();
	});

	it("doesn't open too many streams", async () => {
		const streams = Array.from({ length: 8 }, () => app.readEvents(0, () => false));
		await vi.waitFor(() => expect(app.readEvents(0, () => true)).rejects.toThrow("429"));
		await app.getApp().stop();
		for (const events of await Promise.all(streams)) expect(events.at(-1)).toEqual({ type: "end" });
	});

	it("ends everything when it stops, and says so to those who still ask", async () => {
		const { address, stop } = app.getApp();
		const { id } = await app.startJob({ mode: "check", startUrls: ["https://site.test/"] });
		const stopping = stop();
		expect(await sendJob({})).toBe("503 closing");
		await Promise.all([stopping, stop()]);

		expect(work.getRuns()[0].extras.signal.aborted).toBe(true);
		expect(await readdir(join(dir, ".webspider-app", "jobs"))).toEqual([`${id}.json`]);
		await expect(ask(address, "/")).rejects.toThrow("ECONNREFUSED");
	});

	it("opens itself in the browser with a new code each time, and leaves no file behind", async () => {
		const opened: string[] = [];
		vi.spyOn(StartPage.prototype, "show").mockImplementation((address) => {
			opened.push(address);
			return Promise.resolve();
		});
		await app.getApp().openInBrowser();
		await app.getApp().openInBrowser();

		expect(new Set(opened).size).toBe(2);
		for (const address of opened) {
			expect(address.startsWith(`${app.getApp().address}/#start=`)).toBe(true);
			expect((await app.send("/api/session", { code: address.split("=")[1] })).status).toBe(200);
		}
		const { port } = new URL(app.getApp().address);
		await writeFile(join(dir, ".webspider-app", `start-${port}.html`), "");
		await app.getApp().stop();
		expect(await readdir(join(dir, ".webspider-app"))).toEqual(["jobs"]);
	});

	it("uses the port it is given, and leaves nothing running when that is taken", async () => {
		const { port } = new URL(app.getApp().address);
		await expect(startTestApp(join(dir, "other"), { port: Number(port) })).rejects.toThrow("another program uses it");
		await app.getApp().stop();
		const next = await startTestApp(join(dir, "other"), { port: Number(port) });
		expect(next.getApp().address).toBe(`http://127.0.0.1:${port}`);
		await next.getApp().stop();
	});
});

import type { AppServerOptions, RunningApp } from "../../src/lib/appServer";
import type { AppEvent, JobDetail, JobRequest, JobView, SessionReply } from "../../src/types/app";
import type { IncomingHttpHeaders } from "node:http";

import { mkdtemp, rm } from "node:fs/promises";
import { request as startRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";

import { buildPage } from "../../scripts/bundles";
import { startAppServer } from "../../src/lib/appServer";

/** The source of the page that a test's app has, unless the test gives another one. */
const PAGE_SOURCE = "test/fixtures/appPage";
const JSON_TYPE = "application/json";

/** What came back. */
export type TestReply = { status: number; headers: IncomingHttpHeaders; text: string };

/** What to ask. A header that is undefined is left out. */
type TestRequest = {
	method?: string;
	headers?: Record<string, string | string[] | undefined>;
	body?: string;
};

/**
 * Make one request. Unlike `fetch`, it can send any `Host` and `Origin`, and doesn't clean up the path.
 * @param address The server's address. Every name ending in ".localhost" is this computer
 * @param path The path, sent as it is
 * @param options What else to send
 * @return A promise that resolves to the answer
 */
export async function ask(address: string, path: string, options: TestRequest = {}): Promise<TestReply> {
	const { method = "GET", headers = {}, body } = options;
	const url = new URL(address);
	const sent = Object.fromEntries(
		Object.entries({ Host: url.host, ...headers }).filter(([, value]) => value !== undefined),
	) as Record<string, string | string[]>;
	return new Promise((resolve, reject) => {
		const request = startRequest(
			{ host: "127.0.0.1", port: url.port, path, method, headers: sent, setHost: false, agent: false },
			(response) => {
				const pieces: Buffer[] = [];
				response.on("data", (piece: Buffer) => pieces.push(piece));
				response.on("error", reject);
				response.on("end", () =>
					resolve({
						status: response.statusCode ?? 0,
						headers: response.headers,
						text: Buffer.concat(pieces).toString("utf8"),
					}),
				);
			},
		);
		request.on("error", reject);
		request.end(body);
	});
}

/**
 * TestApp is a running app, with what its page would do.
 */
export class TestApp {
	private app: RunningApp;
	private secret: string;
	/** What the server logged. */
	private log: string[];

	public constructor(app: RunningApp, secret: string, log: string[]) {
		this.app = app;
		this.secret = secret;
		this.log = log;
	}

	/** Get the app itself. */
	public getApp(): RunningApp {
		return this.app;
	}

	/** Get the session's secret, as the page has it. */
	public getSecret(): string {
		return this.secret;
	}

	/** Get what the server logged. */
	public getLog(): string[] {
		return this.log;
	}

	/** Get the headers that the page sends with every command. */
	public getHeaders(): Record<string, string> {
		return {
			Authorization: `Bearer ${this.secret}`,
			Origin: this.app.address,
			"Content-Type": JSON_TYPE,
		};
	}

	/** Read something, as the page does. */
	public async read<T>(path: string): Promise<T> {
		const reply = await ask(this.app.address, path, { headers: { Authorization: `Bearer ${this.secret}` } });
		if (reply.status !== 200) throw new Error(`${path}: ${reply.status} ${reply.text}`);
		return JSON.parse(reply.text) as T;
	}

	/** Send a command, as the page does. */
	public async send(path: string, value: unknown = {}): Promise<{ status: number; value: Record<string, unknown> }> {
		const body = JSON.stringify(value);
		const headers = { ...this.getHeaders(), "Content-Length": String(Buffer.byteLength(body)) };
		const reply = await ask(this.app.address, path, { method: "POST", headers, body });
		return { status: reply.status, value: JSON.parse(reply.text) as Record<string, unknown> };
	}

	/** Start a job. It fails when the server refuses it. */
	public async startJob(request: JobRequest): Promise<JobView> {
		const { status, value } = await this.send("/api/jobs", request);
		if (status !== 201) throw new Error(`The job was refused: ${JSON.stringify(value)}`);
		return (value as { job: JobView }).job;
	}

	/** Get everything about a job. */
	public async getJob(id: string): Promise<JobDetail> {
		return this.read<JobDetail>(`/api/jobs/${id}`);
	}

	/** Wait until a job is as it should be. */
	public async waitForJob(id: string, isReady: (job: JobView) => boolean, timeout = 50_000): Promise<JobDetail> {
		return vi.waitFor(
			async () => {
				const detail = await this.getJob(id);
				if (!isReady(detail.job)) throw new Error(`The job is ${detail.job.status}: ${detail.job.error}`);
				return detail;
			},
			{ timeout, interval: 50 },
		);
	}

	/** Wait until a job has ended. */
	public async waitForEnd(id: string): Promise<JobDetail> {
		return this.waitForJob(id, ({ endedAt }) => endedAt !== null);
	}

	/**
	 * Read the events until one of them is the last to read, or the stream ends.
	 * @param after The number of the last event that is known
	 * @param isLast Says when to stop
	 * @return A promise that resolves to the events
	 */
	public async readEvents(after: number, isLast: (event: AppEvent) => boolean): Promise<AppEvent[]> {
		const reply = await fetch(`${this.app.address}/api/events?after=${after}`, {
			headers: { Authorization: `Bearer ${this.secret}` },
		});
		if (!reply.ok || !reply.body) throw new Error(`No stream: ${reply.status} ${await reply.text()}`);
		const events: AppEvent[] = [];
		let text = "";
		const decoder = new TextDecoder();
		for await (const piece of reply.body) {
			const lines = (text + decoder.decode(piece, { stream: true })).split("\n");
			text = lines.pop() ?? "";
			for (const line of lines) {
				const event = JSON.parse(line) as AppEvent;
				events.push(event);
				// Leaving the loop also closes the stream.
				if (isLast(event)) return events;
			}
		}
		return events;
	}
}

/** Get the session's secret with a new start code, as the page does. */
async function connect({ address, createStartAddress }: RunningApp): Promise<string> {
	const reply = await fetch(`${address}/api/session`, {
		method: "POST",
		headers: { "Content-Type": JSON_TYPE, Origin: address },
		body: JSON.stringify({ code: createStartAddress().split("=")[1] }),
	});
	return ((await reply.json()) as SessionReply).secret;
}

/**
 * Start the app for a test.
 * @param outputDir The folder that jobs write in
 * @param options What is different
 * @return A promise that resolves to the app, which the test must stop
 */
export async function startTestApp(outputDir: string, options: Partial<AppServerOptions> = {}): Promise<TestApp> {
	const log: string[] = [];
	const add = (message: string): void => void log.push(message);
	const pageDir = await mkdtemp(join(tmpdir(), "webspider-page-"));
	try {
		if (options.pageDir === undefined) await buildPage(PAGE_SOURCE, pageDir);
		const logger = { info: add, debug: add, warn: add, error: add };
		const app = await startAppServer({ logger, pageDir, outputDir, ...options });
		return new TestApp(app, await connect(app), log);
	} finally {
		// The server has read it into memory.
		await rm(pageDir, { recursive: true, force: true });
	}
}

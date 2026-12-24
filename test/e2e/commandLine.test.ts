import type { BrowserSession } from "../../src/types/browser";
import type { MirrorManifest } from "../../src/types/mirror";
import type { CheckReport } from "../../src/types/report";
import type { ProgramResult } from "../fixtures/commandLine";
import type { FixtureAnswer, FixtureSite } from "../fixtures/fixtureSite";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { APP_NAME, VERSION } from "../../src/lib/appInfo";
import { PROGRAM_PATH, runProgram } from "../fixtures/commandLine";
import { startFixtureSite } from "../fixtures/fixtureSite";
import { listFiles } from "../fixtures/mirrorRun";
import { addSamplePages, makePage } from "../fixtures/sampleSite";
import { startTestBrowser } from "../fixtures/testBrowser";

const SECRET = "s3cret-value-1234567";
/** What moves the cursor or changes colours in a terminal, and what turns text around. */
const CONTROL_PATTERN = /[\x00-\x09\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e]/;

let folder: string;
let sample: FixtureSite;
let browser: BrowserSession;
const sites: FixtureSite[] = [];

beforeAll(async () => {
	folder = mkdtempSync(join(tmpdir(), "webspider-cli-"));
	sample = await startSite(addSamplePages);
	browser = await startTestBrowser();
	await browser.context.setOffline(true);
});

afterAll(async () => {
	await browser?.close();
	for (const site of sites) await site.close();
	rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
});

/** Start a site that ends with the tests. */
async function startSite(addPages: (site: FixtureSite) => void): Promise<FixtureSite> {
	const site = await startFixtureSite();
	sites.push(site);
	addPages(site);
	return site;
}

/** Make an empty folder for one run. */
function makeRunFolder(): string {
	return mkdtempSync(join(folder, "run-"));
}

/** Read a JSON file of a run's "out" folder. */
function readJson<T>(cwd: string, name: string): T {
	return JSON.parse(readFileSync(join(cwd, "out", name), "utf8")) as T;
}

/** Run a command with "out" as its output folder and without a delay. */
async function run(cwd: string, ...args: string[]): Promise<ProgramResult> {
	return runProgram([...args, "-o", "out", "--delay", "0"], cwd);
}

describe("webspider check", () => {
	it("finds the site's links and writes a report that opens in Chrome", async () => {
		const cwd = makeRunFolder();
		const { exitCode, stdout, stderr } = await run(cwd, "check", sample.getUrl("/"));

		// With a helper of the bundler in the functions sent to a page, this would be 1 page without links.
		const report = readJson<CheckReport>(cwd, "report.json");
		expect(report.summary).toMatchObject({ pagesCrawled: 13, brokenAnchors: 2, stopReason: null });
		expect(report.broken.map(({ url }) => url)).toContain(sample.getUrl("/missing.html"));
		expect(report.urls.map(({ url }) => url)).toContain(sample.getUrl("/img/imported.png"));
		expect(exitCode).toBe(0);
		expect(stdout).toContain(`Report:     ${join(cwd, "out", "report.html")}`);
		// A pipe gets whole lines, and progress stays out of the result. A slow computer adds some with the time.
		const steps = stderr.split("\n").filter((line) => !/\d+s$/.test(line));
		expect(steps).toEqual(["Starting the browser...", "Checking...", "Writing the report...", ""]);
		expect(stdout + stderr).not.toMatch(CONTROL_PATTERN);

		const page = await browser.context.newPage();
		await page.goto(pathToFileURL(join(cwd, "out", "report.html")).href);
		await page.getByText(sample.getUrl("/missing.html")).first().waitFor();
		await page.close();
	});

	it("ends with 1 for broken links only when it is asked to, and leaves the anchors out with --no-anchors", async () => {
		const site = await startSite((added) => added.add("/", makePage("Home", '<a href="#nothing">Nothing</a>')));

		expect((await run(makeRunFolder(), "check", site.getUrl("/"))).exitCode).toBe(0);
		expect((await run(makeRunFolder(), "check", site.getUrl("/"), "--fail-on-broken")).exitCode).toBe(1);
		expect((await run(makeRunFolder(), "check", site.getUrl("/"), "--fail-on-broken", "--no-anchors")).exitCode).toBe(
			0,
		);
	});

	it.each<[name: string, answer: FixtureAnswer, withFlag: number]>([
		["blocks everything", { status: 403 }, 3],
		["doesn't answer", { drop: "before" }, 1],
		["answers with 500", { status: 500 }, 1],
	])("ends with 3 when the site %s, so that no page could be read", async (_name, answer, withFlag) => {
		const site = await startSite((added) => ["/", "/robots.txt"].forEach((path) => added.add(path, answer)));
		const cwd = makeRunFolder();
		const plain = await run(cwd, "check", site.getUrl("/"));

		expect(plain.exitCode).toBe(3);
		expect(plain.stdout).toContain("Pages:      0 read\n  Note:       No page could be read");
		expect(plain.stdout).toContain("Report:     ");
		expect((await run(makeRunFolder(), "check", site.getUrl("/"), "--fail-on-broken")).exitCode).toBe(withFlag);
	});

	it("ends with 0 for a start address that is a file", async () => {
		const site = await startSite((added) => added.add("/a", { body: "%PDF-", type: "application/pdf" }));

		expect((await run(makeRunFolder(), "check", site.getUrl("/a"), "--fail-on-broken")).exitCode).toBe(0);
	});

	it("doesn't count a blocked link as broken", async () => {
		const site = await startSite((added) => {
			added.add("/", makePage("Home", '<a href="/members">Members</a>'));
			added.add("/members", { status: 403 });
		});
		const { exitCode, stdout } = await run(makeRunFolder(), "check", site.getUrl("/"), "--fail-on-broken");

		expect(exitCode).toBe(0);
		expect(stdout).toContain("1 blocked");
	});

	it("prints only JSON with --json, and only the summary with --quiet", async () => {
		const [json, quiet] = await Promise.all([
			run(makeRunFolder(), "check", sample.getUrl("/about.html"), "--json", "--depth", "0"),
			run(makeRunFolder(), "check", sample.getUrl("/about.html"), "--quiet", "--depth", "0"),
		]);

		expect(json.stderr).toBe("");
		expect(JSON.parse(json.stdout)).toMatchObject({ mode: "check", stopReason: null, summary: { pagesCrawled: 1 } });
		expect(quiet.stderr).toBe("");
		expect(quiet.stdout).toMatch(/^Check done after /);
	});

	it("finishes the report when nobody reads its output any more", async () => {
		const cwd = makeRunFolder();
		const args = [PROGRAM_PATH, "check", sample.getUrl("/about.html"), "-o", "out", "--verbose", "--delay", "0"];
		const child = spawn(process.execPath, args, { cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
		child.stdout.destroy();
		child.stderr.destroy();
		const exitCode = await new Promise((resolve) => child.once("close", resolve));

		expect(exitCode).toBe(0);
		expect(readJson<CheckReport>(cwd, "report.json").summary.pagesCrawled).toBeGreaterThan(5);
	});

	it("writes to a new folder of its own when none is given", async () => {
		const cwd = makeRunFolder();
		await runProgram(["check", sample.getUrl("/about.html"), "--depth", "0", "--quiet"], cwd);

		const [name] = readdirSync(join(cwd, "webspider-out"));
		expect(name).toMatch(/^check-127\.0\.0\.1-\d{8}-\d{6}$/);
		expect(existsSync(join(cwd, "webspider-out", name, "report.html"))).toBe(true);
	});
});

describe("webspider mirror", () => {
	it("saves a copy that opens from disk", async () => {
		const cwd = makeRunFolder();
		const { exitCode, stdout } = await run(cwd, "mirror", sample.getUrl("/"), "--reject", "zip,pdf");
		const homePath = /^ {2}Open: +(.+)$/m.exec(stdout)?.[1] ?? "";

		expect(exitCode).toBe(0);
		const manifest = readJson<MirrorManifest>(cwd, "mirror.json");
		expect(manifest).toMatchObject({ state: "finished", summary: { pages: 13 } });
		expect(manifest.entries.some(({ url }) => /\.(zip|pdf)$/.test(url))).toBe(false);
		const page = await browser.context.newPage();
		await page.goto(pathToFileURL(homePath).href);
		await page.getByRole("link", { name: "About" }).click();
		expect(await page.title()).toBe("About");
		await page.close();
	});

	it("stops at --max-total-size and says so", async () => {
		const { exitCode, stdout } = await run(makeRunFolder(), "mirror", sample.getUrl("/"), "--max-total-size", "2k");

		expect(exitCode).toBe(0);
		expect(stdout).toContain("Note:       A limit was reached");
	});

	it("ends with 3 when nothing could be saved", async () => {
		const { exitCode, stdout } = await run(makeRunFolder(), "mirror", sample.getUrl("/missing.html"));

		expect(exitCode).toBe(3);
		expect(stdout).toContain("The start address wasn't saved: HTTP 404");
	});
});

describe("the command line", () => {
	it("ends with 2 and one sentence for wrong usage, before anything is started", async () => {
		const url = sample.getUrl("/");
		sample.clearRequests();
		const cases: [args: string[], message: string][] = [
			[["check", url, "--max-ulrs", "5"], 'There is no option "--max-ulrs". Did you mean --max-urls?'],
			[["check", url, "--depth"], "--depth needs a value: <n>."],
			[["check", url, "-c", "0"], '--concurrency must be a whole number from 1 to 32, not "0".'],
			[["mirror", "example.com"], "Start addresses must be whole web addresses"],
			[["check"], "Which site?"],
			[["chekc", url], "Did you mean check?"],
			[["check", url, "--browser", "nonexistent"], 'No browser found at "nonexistent".'],
		];
		for (const [args, message] of cases) {
			const cwd = makeRunFolder();
			const { exitCode, stdout, stderr } = await runProgram(args, cwd);
			expect(stderr, args.join(" ")).toMatch(/^ERROR: [^\n]+\n$/);
			expect(stderr).toContain(message);
			expect(stdout).toBe("");
			expect(exitCode).toBe(2);
			expect(readdirSync(cwd)).toEqual([]);
		}
		expect(sample.getRequests()).toEqual([]);
	});

	it("ends with 3 when the browser doesn't start", async () => {
		// Node is a program, but not a browser.
		const args = ["check", sample.getUrl("/"), "--browser", process.execPath];
		const { exitCode, stderr } = await run(makeRunFolder(), ...args);

		expect(exitCode).toBe(3);
		expect(stderr).toMatch(/^ERROR: The browser ".+" didn't start: /m);
	});

	it("ends with 3 when the computer has no browser, which isn't wrong usage", async () => {
		const cwd = makeRunFolder();
		const env = { CHROME_PATH: join(cwd, "gone") };
		const { exitCode, stderr } = await runProgram(["check", sample.getUrl("/"), "-o", "out"], cwd, env);

		expect(exitCode).toBe(3);
		expect(stderr).toMatch(/^ERROR: CHROME_PATH names a browser that isn't there\. /);
		expect(readdirSync(cwd)).toEqual([]);
	});

	it("shows its help and version", async () => {
		const cwd = makeRunFolder();
		const help = await runProgram(["--help"], cwd);

		expect(help).toMatchObject({ exitCode: 0, stderr: "" });
		expect(help.stdout).toContain(`${APP_NAME} ${VERSION}`);
		expect(await runProgram(["--version"], cwd)).toEqual({ exitCode: 0, stdout: `${VERSION}\n`, stderr: "" });
	});

	it("uses the secrets in files, and shows them nowhere", async () => {
		const login = `Basic ${Buffer.from(`ann:${SECRET}`).toString("base64")}`;
		const site = await startSite((added) => {
			added.add("/", ({ headers }) => {
				const isIn =
					headers["x-pass"] === SECRET && headers.cookie === `sid=${SECRET}` && headers.authorization === login;
				const status = headers.authorization ? 403 : 401;
				const challenge = { "www-authenticate": 'Basic realm="x"' };
				return isIn ? makePage("In", '<a href="/next">Next</a>') : { status, headers: challenge, body: "No" };
			});
		});
		const cwd = makeRunFolder();
		// As Windows PowerShell writes it.
		writeFileSync(join(cwd, "headers.txt"), `\ufeff# Ours\r\nX-Pass: ${SECRET}\r\n`, "utf16le");
		writeFileSync(join(cwd, "cookies.txt"), `sid=${SECRET}\n`);
		writeFileSync(join(cwd, "urls.txt"), site.getUrl("/").replace("://", `://ann:${SECRET}@`));
		const files = ["--header-file", "headers.txt", "--cookie-file", "cookies.txt", "--url-file", "urls.txt"];
		const { stdout, stderr } = await run(cwd, "check", ...files, "--verbose");

		expect(readJson<CheckReport>(cwd, "report.json").summary).toMatchObject({ pagesCrawled: 1, broken: 1 });
		const written = (await listFiles(join(cwd, "out"))).map((name) => readFileSync(join(cwd, "out", name), "utf8"));
		for (const text of [stdout, stderr, ...written]) {
			expect(text).not.toContain(SECRET);
			expect(text).not.toContain(login.slice(6));
		}
	});

	it("never repeats a secret in a message about it", async () => {
		const url = sample.getUrl("/");
		for (const args of [
			["check", url, "--header", SECRET],
			["check", url, "--cookie", SECRET],
			["check", url, "--hedaer", `X-Key: ${SECRET}`],
			["check", url, `--hedaer=X-Key: ${SECRET}`],
			["check", url, `--quiet=${SECRET}`],
			["check", `ann:${SECRET}@example.com`],
			["check", url, "--exclude", `re:ann:${SECRET}@example.com/(`],
			["check", url, "--browser", `ann:${SECRET}@example.com`],
			["check", url, "--output", `ann:${SECRET}@example.com`],
			["check", url, "--cookie-file", `laravel=${SECRET}`],
			[url.replace("://", `://ann:${SECRET}@`)],
		]) {
			const { exitCode, stderr } = await runProgram(args, folder);
			expect(exitCode).toBe(2);
			expect(stderr).not.toContain(SECRET);
		}
	});

	it("keeps control characters of a page out of the terminal", async () => {
		const site = await startSite((added) => {
			const evil = "\x1b[2J\x1b]0;owned\x07\u202e\x9b31m";
			added.add("/", makePage(`Home${evil}`, `<a href="/a${evil}">x${evil}</a><a href="http://[${evil}">y</a>`));
		});
		for (const command of ["check", "mirror"]) {
			const { stdout, stderr } = await run(makeRunFolder(), command, site.getUrl("/"), "--verbose");
			expect(stdout).toContain("/a%1B[2J");
			expect(stdout + stderr).not.toMatch(CONTROL_PATTERN);
		}
	});
});

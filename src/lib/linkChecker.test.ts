import type { SiteAnswer, SiteClient } from "./siteClient";
import type { Mock } from "vitest";

import { describe, expect, it, vi } from "vitest";

import { Readable } from "node:stream";

import { LinkChecker } from "./linkChecker";

const URL_A = new URL("https://site.test/a");
const LOGGER = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };

/** An answer, its body, and its type as the header has it. */
type FakeAnswer = Partial<SiteAnswer<never>> & { body?: string | Buffer; fullType?: string };

/** The checker of a test, and what it asked for. */
type TestChecker = { checker: LinkChecker; request: Mock; openBody: Mock; getMethods: () => string[] };

/** Make a checker whose requests get these answers: one for HEAD, one for GET. */
function makeChecker(head: FakeAnswer, get: FakeAnswer = {}): TestChecker {
	const openBody = vi.fn();
	const request = vi.fn<(url: URL, options: Parameters<SiteClient["request"]>[1]) => Promise<unknown>>(
		async (_url, { method, read }) => {
			const { body = "", fullType, ...changes } = method === "HEAD" ? head : get;
			const answer = {
				status: 200,
				headers: {},
				contentType: "",
				error: null,
				failure: null,
				content: null,
				isFromBrowser: false,
				...changes,
			};
			if (!read || answer.status === null) return answer;
			const headers = { "content-type": fullType ?? answer.contentType };
			openBody.mockImplementation(() => Readable.from([Buffer.from(body)]));
			return { ...answer, content: await read({ status: answer.status, headers, openBody }) };
		},
	);
	const checker = new LinkChecker({ request } as unknown as SiteClient, LOGGER, 30_000);
	const getMethods = (): string[] => request.mock.calls.map(([, { method }]) => method);
	return { checker, request, openBody, getMethods };
}

describe("LinkChecker", () => {
	it("asks with HEAD, for ten seconds at most, and trusts a good answer", async () => {
		const { checker, request, getMethods } = makeChecker({ status: 204 });

		expect(await checker.check(URL_A, false)).toMatchObject({ status: 204, content: null });
		expect(getMethods()).toEqual(["HEAD"]);
		expect(request).toHaveBeenCalledWith(URL_A, { method: "HEAD", timeoutMs: 10_000 });
	});

	it.each([400, 401, 403, 404, 405, 500, 501, 503])("asks again with GET when HEAD gets %d", async (status) => {
		const { checker, getMethods } = makeChecker({ status }, { status: 200 });

		expect(await checker.check(URL_A, false)).toMatchObject({ status: 200 });
		expect(getMethods()).toEqual(["HEAD", "GET"]);
	});

	it("leaves the body alone when it asks with GET, so that a large file isn't downloaded", async () => {
		const { checker, openBody } = makeChecker({ status: 405 }, { contentType: "application/zip", body: "PK" });

		expect((await checker.check(URL_A, false)).content).toBeNull();
		expect((await checker.confirm(URL_A)).content).toBeNull();
		expect(openBody).not.toHaveBeenCalled();
	});

	it.each(["dropped", "timeout"] as const)("asks again with GET when HEAD gets no answer: %s", async (failure) => {
		const { checker, getMethods } = makeChecker({ status: null, failure, error: "No" }, { status: 200 });

		expect(await checker.check(URL_A, false)).toMatchObject({ status: 200 });
		expect(getMethods()).toEqual(["HEAD", "GET"]);
	});

	it.each<[string, FakeAnswer]>([
		["the host isn't there", { status: null, failure: "unreachable", error: "No" }],
		["there were too many requests", { status: 429 }],
		["it is a test for people", { status: 403, headers: { "cf-mitigated": "challenge" } }],
		["the browser had to ask, with GET", { status: 404, isFromBrowser: true }],
		["there are too many redirects", { status: 302, failure: "unreachable", error: "More than 20 redirects" }],
	])("doesn't ask again when %s", async (_name, head) => {
		const { checker, getMethods } = makeChecker(head);
		await checker.check(URL_A, false);

		expect(getMethods()).toEqual(["HEAD"]);
	});

	it("reads a style sheet, also one that only its type gives away", async () => {
		const css = { contentType: "text/css", body: "a { color: red }" };
		const known = makeChecker({}, css);
		const found = makeChecker({ contentType: "text/css" }, css);

		expect(await known.checker.check(URL_A, true)).toMatchObject({ content: css.body });
		expect(known.getMethods()).toEqual(["GET"]);
		expect(await found.checker.check(URL_A, false)).toMatchObject({ content: css.body });
		expect(found.getMethods()).toEqual(["HEAD", "GET"]);
	});

	it("reads a style sheet that only GET shows to be one", async () => {
		const css = { contentType: "text/css", fullType: "Text/CSS; charset=utf-8", body: "a { color: red }" };
		const { checker, getMethods } = makeChecker({ status: 405 }, css);

		expect(await checker.check(URL_A, false)).toMatchObject({ content: css.body });
		expect(getMethods()).toEqual(["HEAD", "GET"]);
	});

	it.each<[string, FakeAnswer]>([
		["an error", { status: 404, contentType: "text/css" }],
		["a page", { contentType: "text/html" }],
		["a redirect that opens an app", { status: 302, contentType: "text/css" }],
	])("finds no CSS in %s", async (_name, answer) => {
		const { checker } = makeChecker({}, { ...answer, body: "url(a.png)" });

		expect((await checker.check(URL_A, true)).content).toBe("");
	});

	it.each([
		["its header", "text/css; charset=windows-1252", 'url("caf\xe9.png")'],
		["its own label", "text/css", '@charset "iso-8859-1"; url("caf\xe9.png")'],
		["UTF-8, without either", "text/css", 'url("caf\xc3\xa9.png")'],
	])("reads a style sheet in the character set of %s", async (_name, fullType, bytes) => {
		const body = Buffer.from(bytes, "latin1");
		const { checker } = makeChecker({}, { contentType: "text/css", fullType, body });

		expect((await checker.check(URL_A, true)).content).toContain('url("café.png")');
	});

	it("reads the start of a style sheet that is too long, and says so", async () => {
		const { checker } = makeChecker({}, { contentType: "text/css", body: Buffer.alloc(11 * 1024 * 1024, "a") });
		const { content } = await checker.check(URL_A, true);

		expect(content).toHaveLength(10 * 1024 * 1024);
		expect(LOGGER.warn).toHaveBeenCalledWith(expect.stringContaining("Only the first 10.0 MB"));
	});
});

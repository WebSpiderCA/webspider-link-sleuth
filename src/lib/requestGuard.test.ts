import type { IncomingMessage } from "node:http";

import { describe, expect, it } from "vitest";

import { AppError } from "./httpReplies";
import { checkCommand, checkSource, getBearer, parseTarget } from "./requestGuard";

const HOST = "127.0.0.1:5000";
const OWN = { host: HOST, origin: `http://${HOST}` };
const COMMAND = { ...OWN, "content-type": "application/json", "content-length": "2" };

/** Make a request with these headers. A list is a header that came more than once. */
function makeRequest(headers: Record<string, string | string[]>, url = "/"): IncomingMessage {
	const headersDistinct = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, [value].flat()]));
	return { url, headersDistinct } as unknown as IncomingMessage;
}

/** Get the code of the error something throws, or null when it doesn't. */
function getCode(run: () => unknown): string | null {
	try {
		run();
		return null;
	} catch (err) {
		if (err instanceof AppError) return err.getCode();
		throw err;
	}
}

describe("parseTarget", () => {
	it("splits the path from the query, and decodes neither", () => {
		const { path, query } = parseTarget(makeRequest({}, "/api/a%2Fb?after=12&x=%20"));
		expect(path).toBe("/api/a%2Fb");
		expect([...query]).toEqual([
			["after", "12"],
			["x", " "],
		]);
	});

	it.each(["//evil.test/api/jobs", "http://evil.test/", "*", "", "/a b", "/é", "evil.test:443"])(
		"refuses %j",
		(url) => {
			expect(getCode(() => parseTarget(makeRequest({}, url)))).toBe("bad-request");
		},
	);
});

describe("checkSource", () => {
	it("lets the page's own requests through", () => {
		for (const headers of [{ host: HOST }, OWN, { ...OWN, "sec-fetch-site": "same-origin" }]) {
			expect(getCode(() => checkSource(makeRequest(headers), HOST))).toBeNull();
		}
		expect(getCode(() => checkSource(makeRequest({ host: HOST, "sec-fetch-site": "none" }), HOST))).toBeNull();
	});

	it.each([
		{ host: "evil.test:5000" },
		{ host: "localhost:5000" },
		{ host: "127.0.0.1" },
		{ host: "127.0.0.1:5001" },
		{ host: "127.0.0.1.evil.test:5000" },
		{},
		{ host: HOST, origin: "http://evil.test" },
		{ host: HOST, origin: "http://127.0.0.1:5001" },
		{ host: HOST, origin: "http://localhost:5000" },
		{ host: HOST, origin: "https://127.0.0.1:5000" },
		{ host: HOST, origin: "null" },
		{ host: HOST, origin: "" },
		{ host: HOST, "sec-fetch-site": "cross-site" },
		{ host: HOST, "sec-fetch-site": "same-site" },
	])("refuses %j", (headers) => {
		expect(getCode(() => checkSource(makeRequest(headers as Record<string, string>), HOST))).toBe("forbidden");
	});

	it("refuses two hosts or origins: which one counts would be a guess", () => {
		expect(getCode(() => checkSource(makeRequest({ host: [HOST, "evil.test"] }), HOST))).toBe("bad-request");
		const headers = { host: HOST, origin: [OWN.origin, "http://evil.test"] };
		expect(getCode(() => checkSource(makeRequest(headers), HOST))).toBe("bad-request");
	});

	it("lets a link on another site lead to the page, but still only by its own name", () => {
		const headers = { host: HOST, "sec-fetch-site": "cross-site" };
		expect(getCode(() => checkSource(makeRequest(headers), HOST, true))).toBeNull();
		expect(getCode(() => checkSource(makeRequest({ ...headers, host: "evil.test" }), HOST, true))).toBe("forbidden");
	});
});

describe("checkCommand", () => {
	it("lets a JSON command through", () => {
		for (const type of ["application/json", "application/json; charset=utf-8", 'Application/JSON;charset="UTF-8"']) {
			expect(getCode(() => checkCommand(makeRequest({ ...COMMAND, "content-type": type })))).toBeNull();
		}
	});

	it.each(["text/plain", "application/x-www-form-urlencoded", "multipart/form-data", "", "application/json-seq"])(
		"refuses the type %j, which a form on another site can send",
		(type) => {
			expect(getCode(() => checkCommand(makeRequest({ ...COMMAND, "content-type": type })))).toBe("wrong-type");
		},
	);

	it("refuses a command that doesn't say where it comes from, or how long it is", () => {
		const noOrigin = { ...COMMAND, origin: [] };
		expect(getCode(() => checkCommand(makeRequest(noOrigin)))).toBe("forbidden");
		const noLength = { ...COMMAND, "content-length": [] };
		expect(getCode(() => checkCommand(makeRequest(noLength)))).toBe("bad-request");
	});

	it("refuses one that is too long, going by what it says", () => {
		expect(getCode(() => checkCommand(makeRequest({ ...COMMAND, "content-length": "262144" })))).toBeNull();
		expect(getCode(() => checkCommand(makeRequest({ ...COMMAND, "content-length": "262145" })))).toBe("too-large");
	});
});

describe("getBearer", () => {
	it("gets the secret, or nothing", () => {
		expect(getBearer(makeRequest({ authorization: "Bearer ab-c_1" }))).toBe("ab-c_1");
		for (const authorization of ["ab-c_1", "Basic ab", "Bearer ", "Bearer a b", "bearer x"]) {
			expect(getBearer(makeRequest({ authorization }))).toBe("");
		}
		expect(getBearer(makeRequest({}))).toBe("");
	});
});

import type { IncomingMessage } from "node:http";

import { Readable } from "node:stream";

import { describe, expect, it } from "vitest";

import { AppError, checkFields, MAX_BODY_BYTES, readJsonBody } from "./httpReplies";

// What is sent, and when a connection ends, is tested in appServer.test.ts.

/** Make a request with this body, in pieces. */
function makeRequest(...pieces: (string | Buffer)[]): IncomingMessage {
	return Readable.from(pieces.map((piece) => Buffer.from(piece))) as IncomingMessage;
}

describe("AppError", () => {
	it("has a status, and names the field only when there is one", () => {
		const error = new AppError("bad-setting", "Too deep.", "settings.depth");
		expect(error.getStatus()).toBe(400);
		expect(error.getReply()).toEqual({
			error: { code: "bad-setting", message: "Too deep.", field: "settings.depth" },
		});
		expect(new AppError("no-session", "No.").getReply()).toEqual({ error: { code: "no-session", message: "No." } });
	});
});

describe("readJsonBody", () => {
	it("reads an object, also when a character is cut in two on the way", async () => {
		const bytes = Buffer.from('{"name":"é"}');
		expect(await readJsonBody(makeRequest(bytes.subarray(0, 10), bytes.subarray(10)))).toEqual({ name: "é" });
	});

	it.each(["", "{", "[]", "null", '"text"', "1", Buffer.from([0x22, 0xff, 0x22])])("refuses %j", async (body) => {
		await expect(readJsonBody(makeRequest(body))).rejects.toThrow(AppError);
	});

	it("reads as much as a command may have, and stops at more", async () => {
		const text = `{"a":"${"x".repeat(MAX_BODY_BYTES - 8)}"}`;
		expect(await readJsonBody(makeRequest(text.slice(0, 9), text.slice(9)))).toHaveProperty("a");
		const request = makeRequest(text, " ", "never read");
		await expect(readJsonBody(request)).rejects.toMatchObject({ code: "too-large" });
		expect(request.destroyed).toBe(true);
	});

	it("refuses a request that breaks off", async () => {
		const request = Readable.from(
			(async function* (): AsyncGenerator<Buffer> {
				yield Buffer.from("{");
				throw new Error("aborted");
			})(),
		) as IncomingMessage;
		await expect(readJsonBody(request)).rejects.toThrow("broke off");
	});
});

describe("checkFields", () => {
	it("refuses a field that doesn't exist, without repeating it", () => {
		expect(() => checkFields({ a: 1 }, ["a", "b"])).not.toThrow();
		expect(() => checkFields({ a: 1, secret: 2 }, ["a"])).toThrow("The request has a field that doesn't exist.");
		expect(() => checkFields(JSON.parse('{"__proto__":1}') as Record<string, unknown>, ["a"])).toThrow(AppError);
		expect(() => checkFields({ c: 1 }, ["a"], "output")).toThrow('in "output"');
	});
});

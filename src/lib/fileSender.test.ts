import type { LocalServer } from "./localServer";

import { once } from "node:events";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { sendFile } from "./fileSender";
import { sendError } from "./httpReplies";
import { startLocalServer } from "./localServer";

let root: string;
let folder: string;
let server: LocalServer;

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "webspider-sender-"));
	folder = join(root, "job");
	await mkdir(join(folder, "a"), { recursive: true });
	await writeFile(join(folder, "a", "film.mp4"), "0123456789");
	await writeFile(join(folder, "empty.txt"), "");
	await writeFile(join(root, "secret.txt"), "secret");
	// Sends whatever path it is asked for: the callers check it against a list first.
	server = await startLocalServer((request, response) => {
		const path = decodeURIComponent((request.url ?? "").slice(2));
		sendFile(request, response, folder, path, { "Content-Type": "video/mp4" }).catch((err) => sendError(response, err));
	}, 0);
});

afterEach(async () => {
	await server.close();
	await rm(root, { recursive: true, force: true });
});

/** Ask for a file. */
async function get(path: string, range?: string): Promise<[status: number, text: string, range: string | null]> {
	const address = `http://127.0.0.1:${server.port}/?${encodeURIComponent(path)}`;
	const reply = await fetch(address, { headers: range === undefined ? {} : { Range: range } });
	return [reply.status, await reply.text(), reply.headers.get("content-range")];
}

/** Send raw text, and get what the answer says about the connection. */
async function getConnection(text: string): Promise<string | undefined> {
	const socket = connect(server.port, "127.0.0.1", () => socket.write(text));
	const [piece] = (await once(socket, "data")) as [Buffer];
	socket.destroy();
	return /^Connection: (.+?)\r$/m.exec(piece.toString())?.[1];
}

describe("sendFile", () => {
	it("sends a file whole", async () => {
		expect(await get("a/film.mp4")).toEqual([200, "0123456789", null]);
		expect(await get("empty.txt")).toEqual([200, "", null]);
	});

	it.each([
		["bytes=0-3", 206, "0123", "bytes 0-3/10"],
		["bytes=4-", 206, "456789", "bytes 4-9/10"],
		["bytes=-3", 206, "789", "bytes 7-9/10"],
		["bytes=-30", 206, "0123456789", "bytes 0-9/10"],
		["bytes=8-99", 206, "89", "bytes 8-9/10"],
		["bytes=10-", 416, "", "bytes */10"],
		["bytes=-0", 416, "", "bytes */10"],
		["bytes=5-2", 200, "0123456789", null],
		["bytes=0-1,4-5", 200, "0123456789", null],
		["bytes=-", 200, "0123456789", null],
		["lines=1-2", 200, "0123456789", null],
	])("sends the part %s", async (range, status, text, contentRange) => {
		expect(await get("a/film.mp4", range)).toEqual([status, text, contentRange]);
	});

	it("sends nothing from outside the folder, by a path or by a link", async () => {
		await symlink(root, join(folder, "link"), "junction");
		for (const path of ["../secret.txt", "a/../../secret.txt", join(root, "secret.txt"), "link/secret.txt"]) {
			const [status, text] = await get(path);
			expect([path, status, text.includes('"not-found"')]).toEqual([path, 404, true]);
		}
	});

	it.each(["", "Range: bytes=0-3\r\n", "Range: bytes=10-\r\n"])(
		"ends the connection when a body came along that nobody asked for (%j)",
		async (range) => {
			const head = `GET /?a/film.mp4 HTTP/1.1\r\nHost: x\r\n${range}`;
			expect(await getConnection(`${head}Content-Length: 1000\r\n\r\nx`)).toBe("close");
			expect(await getConnection(`${head}Transfer-Encoding: chunked\r\n\r\n`)).toBe("close");
			expect(await getConnection(`${head}\r\n`)).toBe("keep-alive");
		},
	);

	it("says that a file isn't there, a folder included", async () => {
		for (const path of ["b", "a", "a/film.mp4/x", "", "x".repeat(5000), "a\0b"]) {
			expect((await get(path))[0]).toBe(404);
		}
	});
});

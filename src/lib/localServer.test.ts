import type { LocalServer } from "./localServer";

import { connect } from "node:net";
import { networkInterfaces } from "node:os";

import { afterEach, describe, expect, it, vi } from "vitest";

import { getLocalAddress, startLocalServer } from "./localServer";

const servers: LocalServer[] = [];

afterEach(async () => {
	for (const server of servers.splice(0)) await server.close();
});

/** Start a server that says "hello". */
async function start(port = 0): Promise<LocalServer> {
	const server = await startLocalServer((_request, response) => void response.end("hello"), port);
	servers.push(server);
	return server;
}

/**
 * Send something, and see what comes until the server ends the connection.
 * @param port The server
 * @param text What to send. The connection stays open after it
 * @return What came, and how long that took
 */
async function talk(port: number, text: string): Promise<{ reply: string; durationMs: number }> {
	const startedMs = performance.now();
	const socket = connect(port, "127.0.0.1", () => socket.write(text));
	let reply = "";
	socket.on("data", (piece: Buffer) => (reply += piece.toString()));
	await new Promise<void>((resolve) => socket.once("close", () => resolve()).once("error", () => resolve()));
	return { reply, durationMs: performance.now() - startedMs };
}

describe("startLocalServer", () => {
	it("listens on this computer only, on a free port", async () => {
		const { port } = await start();
		expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("hello");

		const addresses = Object.values(networkInterfaces()).flatMap((list) => list ?? []);
		const others = addresses.filter(({ internal, family }) => !internal && family === "IPv4");
		for (const { address } of others) {
			await expect(
				new Promise((resolve, reject) => {
					const socket = connect({ port, host: address, timeout: 1000 }, () => resolve(socket.destroy()));
					socket.once("error", reject).once("timeout", () => {
						socket.destroy();
						reject(new Error("timeout"));
					});
				}),
			).rejects.toThrow();
		}
	});

	it("says so when the port is in use", async () => {
		const { port } = await start();
		await expect(start(port)).rejects.toThrow(`Can't use port ${port}: another program uses it.`);
	});

	it("ends the connection of a request that never arrives whole", { timeout: 30_000 }, async () => {
		const { port } = await start();
		const { reply, durationMs } = await talk(port, "GET / HTTP/1.1\r\nHost: x\r\nX-Slow: ");
		expect(reply).toMatch(/^HTTP\/1\.1 408 /);
		expect(durationMs).toBeLessThan(15_000);
	});

	it("ends a connection without anything on it, such as one whose reader is gone", async () => {
		const server = await startLocalServer(() => {}, 0, 100);
		servers.push(server);
		const { durationMs } = await talk(server.port, "GET / HTTP/1.1\r\nHost: x\r\n\r\n");
		// Node would keep it for good.
		expect(durationMs).toBeLessThan(5000);
	});

	it("takes a hundred connections at once, and no more", async () => {
		const { port } = await start();
		const sockets = Array.from({ length: 100 }, () => connect(port, "127.0.0.1"));
		try {
			await Promise.all(sockets.map((socket) => new Promise((resolve) => socket.once("connect", resolve))));
			const { reply, durationMs } = await talk(port, "GET / HTTP/1.1\r\nHost: x\r\n\r\n");
			expect(reply).toBe("");
			expect(durationMs).toBeLessThan(5000);
		} finally {
			for (const socket of sockets) socket.destroy();
		}
	});

	it("frees its port when it closes, also with a connection that doesn't end", async () => {
		const handle = vi.fn();
		const server = await startLocalServer(handle, 0);
		const waiting = talk(server.port, "GET / HTTP/1.1\r\nHost: x\r\n\r\n");
		await vi.waitFor(() => expect(handle).toHaveBeenCalled());
		await server.close();
		await waiting;
		await start(server.port);
	});
});

describe("getLocalAddress", () => {
	it("is written as a browser does it", () => {
		expect(getLocalAddress(5000).origin).toBe("http://127.0.0.1:5000");
		expect(getLocalAddress(80).host).toBe("127.0.0.1");
	});
});

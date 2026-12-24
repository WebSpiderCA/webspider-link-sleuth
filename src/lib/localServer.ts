import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { createServer } from "node:http";

import { getErrorMessage } from "./errors";
import { getErrorCode } from "./safeFile";

/** Only this computer can connect. Never "localhost", which can lead to more than one address, or "0.0.0.0". */
const LOCAL_HOST = "127.0.0.1";

/** How long a request may take to arrive: its headers, and all of it. */
const HEADERS_TIMEOUT_MS = 10_000;
const REQUEST_TIMEOUT_MS = 15_000;
/** How often Node looks for requests that take too long. Its own half a minute would come on top of the limits. */
const CHECK_INTERVAL_MS = 2000;
/** How long a connection may be open without anything on it. A stream has a ping more often than this. */
const IDLE_TIMEOUT_MS = 60_000;
/** Many more than a few open pages need. */
const MAX_CONNECTIONS = 100;
/** How long answers that are on their way get to finish when the server stops. */
const CLOSE_TIMEOUT_MS = 1000;

/** A server that listens. */
export type LocalServer = {
	port: number;
	/**
	 * Stop listening and end every connection.
	 * @return A promise that resolves when the port is free again
	 */
	close: () => Promise<void>;
};

/**
 * Get the address of a server on this computer.
 * @param port Its port
 * @return The address as a browser writes it: without the port when that is 80
 */
export function getLocalAddress(port: number): URL {
	return new URL(`http://${LOCAL_HOST}:${port}`);
}

/**
 * Start a server that only this computer can reach.
 * @param handle Answers a request. It handles its own failures
 * @param port The port, or 0 for a free one
 * @param idleTimeoutMs How long a connection may be open without anything on it. Tests don't wait that long
 * @return A promise that resolves when it listens. It rejects when it can't, such as when the port is in use
 */
export async function startLocalServer(
	handle: (request: IncomingMessage, response: ServerResponse) => void,
	port: number,
	idleTimeoutMs = IDLE_TIMEOUT_MS,
): Promise<LocalServer> {
	const server = createServer(
		{
			headersTimeout: HEADERS_TIMEOUT_MS,
			requestTimeout: REQUEST_TIMEOUT_MS,
			connectionsCheckingInterval: CHECK_INTERVAL_MS,
		},
		handle,
	);
	server.timeout = idleTimeoutMs;
	server.maxConnections = MAX_CONNECTIONS;
	try {
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(port, LOCAL_HOST, resolve);
		});
	} catch (err) {
		const reason = getErrorCode(err) === "EADDRINUSE" ? "another program uses it" : getErrorMessage(err);
		throw new Error(`Can't use port ${port}: ${reason}. Choose another port, or none for a free one.`, { cause: err });
	}
	return { port: (server.address() as AddressInfo).port, close: () => closeServer(server) };
}

/**
 * Stop a server. Connections that are still open after a moment are cut.
 * @param server The server
 * @return A promise that resolves when its port is free again
 */
async function closeServer(server: Server): Promise<void> {
	await new Promise<void>((resolve) => {
		const timer = setTimeout(() => server.closeAllConnections(), CLOSE_TIMEOUT_MS);
		server.close(() => {
			clearTimeout(timer);
			resolve();
		});
		server.closeIdleConnections();
	});
}

import { sleep } from "./cancel";
import { getErrorMessage } from "./errors";

/** How opening an address fails when the connection broke, which may not happen again. */
const DROPPED_PATTERN =
	/net::ERR_(?:CONNECTION_(?:RESET|CLOSED|ABORTED)|EMPTY_RESPONSE|NETWORK_CHANGED|NETWORK_IO_SUSPENDED|HTTP2_PROTOCOL_ERROR|QUIC_PROTOCOL_ERROR|INCOMPLETE_CHUNKED_ENCODING|CONTENT_LENGTH_MISMATCH)/;
/** How it fails when the browser is being closed, which takes a moment: its pages go first. */
const CLOSING_PATTERN = /net::ERR_ABORTED|has been closed|Target closed/;
/** How long to wait then, in steps, until Playwright knows that the browser is gone. */
const CLOSING_WAIT_MS = 100;
const MAX_CLOSING_WAITS = 30;
/** The address at the end of Playwright's message, which a report shows already. */
const ERROR_ADDRESS_PATTERN = / at https?:\S+$/;

type ClosingOptions = {
	/** Says whether the browser still runs. */
	isBrowserRunning: () => boolean;
	/** Cancels the crawl. */
	signal?: AbortSignal;
	/** Tests replace it. */
	sleep?: typeof sleep;
};

/**
 * Get why the browser couldn't open an address, in its own words.
 * @param err What Playwright threw
 * @return The reason in one line, without the address: that can hold a secret, and this may go to the log
 */
export function getBrowserErrorText(err: unknown): string {
	return getErrorMessage(err).replace(ERROR_ADDRESS_PATTERN, "");
}

/**
 * Check whether an address didn't open because the connection broke, so that it is worth another try.
 * @param error The reason, in the browser's words
 * @return True when it broke
 */
export function isDroppedConnection(error: string): boolean {
	return DROPPED_PATTERN.test(error);
}

/**
 * Wait until a browser that is closing is gone, if that is how something failed.
 * @param err How it failed
 * @param options What tells that the browser is gone, and what cancels the wait
 * @return A promise that resolves when the browser is gone or doesn't seem to go, and rejects with the signal's reason
 * when the crawl is cancelled
 */
export async function waitIfClosing(err: unknown, options: ClosingOptions): Promise<void> {
	if (!CLOSING_PATTERN.test(String(err))) return;
	const wait = options.sleep ?? sleep;
	for (let i = 0; i < MAX_CLOSING_WAITS && options.isBrowserRunning(); i++) await wait(CLOSING_WAIT_MS, options.signal);
}

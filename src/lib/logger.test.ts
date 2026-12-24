import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLogger, ignoreLostOutput } from "./logger";

/** What was written, as "<console method> <text>". */
let lines: string[] = [];

/**
 * Log one message of each kind.
 * @param verbose Whether to show debug lines
 * @param quiet Whether to show only errors
 */
function logOneOfEach(verbose: boolean, quiet: boolean): void {
	const logger = createLogger({ verbose, quiet });
	logger.info("info");
	logger.debug("debug");
	logger.warn("warn");
	logger.error("error");
}

describe("createLogger", () => {
	beforeEach(() => {
		lines = [];
		for (const method of ["log", "warn", "error"] as const) {
			vi.spyOn(console, method).mockImplementation((text) => void lines.push(`${method} ${text}`));
		}
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("shows debug lines only when verbose, and warnings and errors on stderr", () => {
		logOneOfEach(false, false);
		expect(lines).toEqual(["log info", "warn warn", "error error"]);
		lines = [];
		logOneOfEach(true, false);
		expect(lines).toEqual(["log info", "log debug", "warn warn", "error error"]);
	});

	it("shows only errors when quiet, even with verbose", () => {
		logOneOfEach(true, true);
		expect(lines).toEqual(["error error"]);
	});

	it("writes each message as one line without secrets or terminal codes", () => {
		const logger = createLogger({ verbose: true, quiet: false });
		for (const log of [logger.info, logger.debug, logger.warn, logger.error]) {
			log("a\n[ok] fake \x1b[2Jline https://u:p@example.com/ cookie: x");
		}
		const cleaned = "a [ok] fake line https://<SECRET>@example.com/ cookie: <SECRET>";
		expect(lines).toEqual(["log", "log", "warn", "error"].map((method) => `${method} ${cleaned}`));
	});
});

describe("ignoreLostOutput", () => {
	it("goes on when the program that read the output has ended", () => {
		const streams = [process.stdout, process.stderr];
		const before = streams.map((stream) => stream.listeners("error"));
		ignoreLostOutput();
		const added = streams.map((stream, index) =>
			stream.listeners("error").filter((listener) => !before[index].includes(listener)),
		);
		try {
			expect(added.map((listeners) => listeners.length)).toEqual([1, 1]);
			// Without a listener, this throws.
			for (const stream of streams) expect(stream.emit("error", new Error("EPIPE"))).toBe(true);
		} finally {
			streams.forEach((stream, index) => {
				for (const listener of added[index]) stream.off("error", listener as () => void);
			});
		}
	});
});

import { EventEmitter } from "node:events";

import { expect, it, vi } from "vitest";

import { logWarnings } from "./programWarnings";

it("logs a warning in the place of Node, without the start code", () => {
	const source = new EventEmitter();
	const printAsItIs = vi.fn();
	source.on("warning", printAsItIs);
	const warn = vi.fn();
	logWarnings(source as unknown as NodeJS.Process, { warn });

	const address = "http://127.0.0.1:50123/#start=secret-code_1";
	source.emit("warning", { name: "electron", message: `Failed to load URL: ${address} with error: ERR_FAILED` });
	source.emit("warning", { name: "DeprecationWarning", message: "something is old" });

	expect(printAsItIs).not.toHaveBeenCalled();
	expect(warn.mock.calls).toEqual([
		["WARN: electron: Failed to load URL: http://127.0.0.1:50123/#start=<SECRET> with error: ERR_FAILED"],
		["WARN: DeprecationWarning: something is old"],
	]);
});

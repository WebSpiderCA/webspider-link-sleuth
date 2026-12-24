import type { Logger } from "../src/types/logger";

/** The app's start code, in the address that it opens with. */
const START_CODE_PATTERN = /#start=\S*/g;

/**
 * Write the warnings of Node and Electron to the log, in the place of Node, which prints them as they are. When a page
 * can't be loaded, Electron's has the whole address, the start code included.
 * @param source What the warnings come from
 * @param logger Gets them, without a start code
 */
export function logWarnings(
	source: Pick<NodeJS.Process, "on" | "removeAllListeners">,
	logger: Pick<Logger, "warn">,
): void {
	source.removeAllListeners("warning");
	source.on("warning", ({ name, message }) => {
		logger.warn(`WARN: ${name}: ${message.replace(START_CODE_PATTERN, "#start=<SECRET>")}`);
	});
}

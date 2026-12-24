import { getErrorMessage } from "./errors";

/** The most causes to follow. An error can be its own cause. */
const MAX_CAUSES = 20;
/** A line of a stack that says where, not what: a message can hold a secret. */
const STACK_LINE_PATTERN = /^\s+at /;

/**
 * Get everything about an error, for `--verbose` and for errors nobody expected.
 * @param err Whatever was thrown
 * @return Its message and stack, then those of each cause, line by line and without secrets
 */
export function getErrorDetails(err: unknown): string[] {
	const lines: string[] = [];
	let current: unknown = err;
	for (let count = 0; count < MAX_CAUSES && current !== undefined; count++) {
		const label = count ? "Cause: " : "";
		if (!(current instanceof Error)) return [...lines, label + getErrorMessage(current)];
		lines.push(`${label}${current.name}: ${getErrorMessage(current)}`);
		lines.push(...(current.stack ?? "").split("\n").filter((line) => STACK_LINE_PATTERN.test(line)));
		current = current.cause;
	}
	return lines;
}

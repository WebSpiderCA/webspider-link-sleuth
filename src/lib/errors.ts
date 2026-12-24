import { shortenText, toSingleLine } from "./format";
import { redactText } from "./redact";
import { isRecord } from "./typeGuards";

/** The longest error message kept in a report. */
const MAX_MESSAGE_LENGTH = 300;
/** Shown when an error says nothing at all: an empty reason in a report would look like no error. */
const UNKNOWN_ERROR = "Unknown error";
/** Where an error says what went wrong, best first. A refused connection in Node can have a code and no message. */
const MESSAGE_FIELDS = ["message", "code", "name"];

/** Playwright's list of what it did, request headers included. Colour codes may come before it on its line. */
const CALL_LOG_PATTERN = /^(?:\x1b\[[\d;]*m|[ \t])*Call log:/m;
/** The Playwright method at the start of its messages, such as "page.goto: ". */
const PLAYWRIGHT_METHOD_PATTERN =
	/^(?:apiRequestContext|apiResponse|browser|browserContext|browserType|frame|page|request|response|route)\.\w+: /;
/** What Node adds about its own switches, which nobody who reads a report can use. */
const NODE_HINT_PATTERN = /; if the root CA is installed locally, try running Node\.js with --use-system-ca$/;

/**
 * Get what went wrong as one short line for a report or the log.
 * @param err Whatever was thrown
 * @return The message, without secrets and never empty
 */
export function getErrorMessage(err: unknown): string {
	const text = findErrorText(err).split(CALL_LOG_PATTERN, 1)[0];
	// The method goes first: "browserContext.addCookies: " would look like the label of a secret.
	const message = toSingleLine(text).replace(PLAYWRIGHT_METHOD_PATTERN, "").replace(NODE_HINT_PATTERN, "");
	return shortenText(redactText(message), MAX_MESSAGE_LENGTH) || UNKNOWN_ERROR;
}

/**
 * Find the text in a thrown value.
 * @param err Whatever was thrown
 * @return The text, or "" when there is none
 */
function findErrorText(err: unknown): string {
	if (!isRecord(err)) return String(err ?? "");
	const texts = MESSAGE_FIELDS.map((field) => err[field]).filter((text): text is string => typeof text === "string");
	return texts.find((text) => text.trim()) ?? "";
}

/**
 * Check whether a value of unknown origin is an object with named fields.
 * @param value The value
 * @return True for an object that isn't null or an array
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

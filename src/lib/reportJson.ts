/**
 * Write an object as JSON, in pieces: its own lists go one item at a time. As one text, a large report would be longer
 * than JavaScript allows.
 * @param value Plain data. Fields that are undefined are left out
 * @param stringify Writes one value as JSON. `toScriptJson` makes the result safe inside a script element
 * @return The JSON, one field or list item a line
 */
export function* renderJson(
	value: object,
	stringify: (value: unknown) => string = (item) => JSON.stringify(item),
): Generator<string> {
	yield "{";
	let separator = "\n";
	for (const [name, field] of Object.entries(value) as [string, unknown][]) {
		if (field === undefined) continue;
		yield `${separator}${stringify(name)}: `;
		if (Array.isArray(field) && field.length) {
			yield* renderList(field, stringify);
		} else {
			yield stringify(field);
		}
		separator = ",\n";
	}
	yield "\n}\n";
}

/**
 * Write a list as JSON, one item a line.
 * @param items The items, at least one
 * @param stringify Writes one item as JSON
 * @return The JSON, in pieces
 */
function* renderList(items: readonly unknown[], stringify: (value: unknown) => string): Generator<string> {
	let separator = "[\n";
	for (const item of items) {
		yield separator + stringify(item);
		separator = ",\n";
	}
	yield "\n]";
}

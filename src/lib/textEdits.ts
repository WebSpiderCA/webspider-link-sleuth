/** A piece of a text to replace. */
export type TextEdit = {
	start: number;
	/** Where the text after it starts. The same as `start` to only add something. */
	end: number;
	/** What comes in its place. */
	text: string;
};

/**
 * Make changes in a text.
 * @param text The text
 * @param edits The changes, in any order. They don't overlap
 * @return The new text
 */
export function applyEdits(text: string, edits: readonly TextEdit[]): string {
	const pieces: string[] = [];
	let copiedIndex = 0;
	for (const edit of [...edits].sort((a, b) => a.start - b.start)) {
		pieces.push(text.slice(copiedIndex, edit.start), edit.text);
		copiedIndex = edit.end;
	}
	return pieces.join("") + text.slice(copiedIndex);
}

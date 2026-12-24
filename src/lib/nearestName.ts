/** Fewer letters than this could be the start of anything. */
const MIN_PREFIX_LENGTH = 3;
/** One mistake is allowed for each so many letters. */
const LETTERS_PER_MISTAKE = 3;
/** Nobody mistypes a longer name, and comparing takes longer with each letter. */
const MAX_NAME_LENGTH = 40;

/**
 * Find the name somebody probably meant.
 * @param typed What they typed
 * @param names The names there are
 * @return The nearest name, or null when none is near
 */
export function findNearestName(typed: string, names: readonly string[]): string | null {
	const name = typed.toLowerCase().replaceAll("_", "-");
	if (!name || name.length > MAX_NAME_LENGTH) return null;
	if (names.includes(name)) return name;
	const longer = names.filter((candidate) => candidate.startsWith(name));
	if (longer.length === 1 && name.length >= MIN_PREFIX_LENGTH) return longer[0];

	let nearest: string | null = null;
	let fewestMistakes = Math.ceil(name.length / LETTERS_PER_MISTAKE) + 1;
	for (const candidate of names) {
		const mistakes = countMistakes(name, candidate);
		if (mistakes >= fewestMistakes) continue;
		nearest = candidate;
		fewestMistakes = mistakes;
	}
	return nearest;
}

/**
 * Count the letters to add, remove, change or swap to make one word of another.
 * @param from The first word
 * @param to The second word
 * @return How many
 */
function countMistakes(from: string, to: string): number {
	// rows[i][j]: from the first i letters of one to the first j of the other.
	const rows: number[][] = [Array.from({ length: to.length + 1 }, (_, index) => index)];
	for (let i = 1; i <= from.length; i++) {
		const row = [i];
		for (let j = 1; j <= to.length; j++) {
			const isSame = from[i - 1] === to[j - 1];
			row[j] = Math.min(rows[i - 1][j] + 1, row[j - 1] + 1, rows[i - 1][j - 1] + (isSame ? 0 : 1));
			const isSwap = i > 1 && j > 1 && from[i - 1] === to[j - 2] && from[i - 2] === to[j - 1];
			if (isSwap) row[j] = Math.min(row[j], rows[i - 2][j - 2] + 1);
		}
		rows.push(row);
	}
	return rows[from.length][to.length];
}

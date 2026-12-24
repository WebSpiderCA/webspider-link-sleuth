import { setShown } from "./dom";

/** How a list makes its rows. */
type RowRules<T> = {
	/** What makes an item the same one as before. */
	getKey: (item: T) => string;
	makeRow: (item: T) => HTMLElement;
	/** Shows what has changed in an item. Without it, a row never changes. */
	updateRow?: (row: HTMLElement, item: T) => void;
};

/**
 * KeyedList keeps an element's rows as a list of items says, and touches only the rows that differ. So the keyboard's
 * place, a selection and open details in the other rows stay.
 */
export class KeyedList<T> {
	private element: HTMLElement;
	private rules: RowRules<T>;
	private rows: Map<string, HTMLElement>;

	/**
	 * Create the list, without rows.
	 * @param element What the rows go into. It has nothing else in it
	 * @param rules How rows are made
	 */
	public constructor(element: HTMLElement, rules: RowRules<T>) {
		this.element = element;
		this.rules = rules;
		this.rows = new Map<string, HTMLElement>();
	}

	/**
	 * Show other items. Without any, the element is hidden.
	 * @param items The items in order, each key once
	 */
	public update(items: readonly T[]): void {
		const { getKey, makeRow, updateRow } = this.rules;
		const keys = new Set(items.map(getKey));
		for (const [key, row] of this.rows) {
			if (keys.has(key)) continue;
			row.remove();
			this.rows.delete(key);
		}
		let next = this.element.firstElementChild;
		for (const item of items) {
			const key = getKey(item);
			const known = this.rows.get(key);
			const row = known ?? makeRow(item);
			if (known) updateRow?.(known, item);
			else this.rows.set(key, row);
			if (row === next) next = row.nextElementSibling;
			else this.element.insertBefore(row, next);
		}
		setShown(this.element, items.length > 0);
	}
}

import type { CheckResult, ResultUrl } from "../types/app";
import type { Referrer } from "../types/report";

import { cleanText } from "./dom";
import { describeProblem } from "./problemTexts";

/** A page where a link is, and what the link says. */
export type FoundPlace = { address: string; text: string };

/** One thing to repair, or to look at, with every place it is found. */
export type Repair = {
	/** What tells it from the others in its list. */
	key: string;
	/** What to show: an address, or the text that should have been one. */
	name: string;
	/** Where it leads, or null when it can't be opened. */
	address: string | null;
	problem: string;
	/** The first places, each page once for each link text. */
	places: FoundPlace[];
	/** How many places there are that aren't in `places`. */
	morePlaces: number;
};

/**
 * Get the addresses of a list, each as one repair.
 * @param items The addresses
 * @param getProblem Says what is wrong with one
 * @return One entry for each address
 */
export function getUrlRepairs(
	items: readonly ResultUrl[],
	getProblem: (item: ResultUrl) => string = (item) => describeProblem(item.problem),
): Repair[] {
	return items.map((item) => ({
		key: item.url,
		name: item.url,
		address: item.url,
		problem: getProblem(item),
		places: item.referrers.map(getPlace),
		morePlaces: Math.max(0, item.referrerCount - item.referrers.length),
	}));
}

/**
 * Group links to a missing part of a page. Putting the part back repairs all of them.
 * @param result The check's result
 * @return One entry for each missing part, in the order they were found
 */
export function getAnchorRepairs({ brokenAnchors }: Pick<CheckResult, "brokenAnchors">): Repair[] {
	return groupPlaces(brokenAnchors.items, ({ from, to, fragment, text }) => ({
		name: `${to}#${fragment}`,
		address: to,
		problem: `The page works, but has no part called "${cleanText(fragment)}"`,
		place: { address: from, text },
	}));
}

/**
 * Group links whose address can't be read, by what they say.
 * @param result The check's result
 * @return One entry for each text
 */
export function getInvalidRepairs({ invalidLinks }: Pick<CheckResult, "invalidLinks">): Repair[] {
	return groupPlaces(invalidLinks.items, ({ raw, from, text }) => ({
		name: cleanText(raw),
		address: null,
		problem: "No browser can open this address",
		place: { address: from, text },
	}));
}

/**
 * Make one entry of all items with the same name.
 * @param items The items
 * @param describe Says what an item is about, and the place it is from
 * @return The entries
 */
function groupPlaces<T>(
	items: readonly T[],
	describe: (item: T) => Omit<Repair, "key" | "places" | "morePlaces"> & { place: FoundPlace },
): Repair[] {
	const repairs = new Map<string, Repair>();
	for (const item of items) {
		const { place, ...rest } = describe(item);
		const repair = repairs.get(rest.name) ?? { key: rest.name, ...rest, places: [], morePlaces: 0 };
		repair.places.push(place);
		repairs.set(rest.name, repair);
	}
	return [...repairs.values()];
}

/** Get a place from the report's way of saying it. */
function getPlace({ from, text }: Referrer): FoundPlace {
	return { address: from, text };
}

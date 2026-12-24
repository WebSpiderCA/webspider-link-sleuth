import type { FoundPlace, Repair } from "./repairs";

import { cleanText, make, makeLink } from "./dom";
import { countThings, formatCount } from "./jobTexts";

/** The places of one repair that are always in sight. */
const MAX_OPEN_PLACES = 3;
/** The longest link text shown. The report has it whole. */
const MAX_LINK_TEXT_LENGTH = 80;

/** What a section says besides its rows. */
type SectionTexts = {
	title: string;
	/** What the list means. */
	help: string;
	/** How many there are in all, when only the first ones are here. */
	total: number;
	/** The whole list, or null when there is none to open. */
	reportAddress: string | null;
	/** Whether it is closed at first. */
	isClosed?: boolean;
};

/**
 * Make a section with a list of repairs.
 * @param repairs The rows
 * @param texts What it says
 * @param itemCount How many items the rows were made from, before they were grouped
 * @return The section, or null when the list is empty
 */
export function makeRepairSection(
	repairs: readonly Repair[],
	texts: SectionTexts,
	itemCount = repairs.length,
): HTMLElement | null {
	return makeSection(repairs.map(makeRepairRow), texts, itemCount);
}

/**
 * Make a section with a list.
 * @param rows The rows
 * @param texts What it says
 * @param itemCount How many items the rows stand for
 * @return The section, or null when there is nothing in it
 */
export function makeSection(
	rows: readonly HTMLElement[],
	{ title, help, total, reportAddress, isClosed = false }: SectionTexts,
	itemCount = rows.length,
): HTMLElement | null {
	if (!rows.length) return null;
	const heading = make("h2", {}, `${title} `, make("span", { class: "count" }, formatCount(total)));
	const list = make("ul", { class: "rows" }, ...rows);
	const content = [make("p", { class: "help" }, help), list, makeCutLine(itemCount, total, reportAddress)];
	if (isClosed) return make("details", { class: "section" }, make("summary", {}, heading), ...content);
	return make("section", { class: "section" }, heading, ...content);
}

/** Say that a list isn't whole, and where the whole one is. Null when it is. */
function makeCutLine(itemCount: number, total: number, reportAddress: string | null): HTMLElement | null {
	if (itemCount >= total) return null;
	const text = `These are the first ${formatCount(itemCount)} of ${formatCount(total)}. `;
	return make("p", { class: "help" }, text, reportAddress && makeLink(reportAddress, "See them all in the report"));
}

/** Make the row of one repair. */
function makeRepairRow({ name, address, problem, places, morePlaces }: Repair): HTMLElement {
	const shownName = cleanText(name);
	return make(
		"li",
		{},
		make("p", { class: "address" }, address === null ? shownName : makeLink(address, shownName)),
		make("p", { class: "problem" }, cleanText(problem)),
		makePlaces(places, morePlaces),
	);
}

/** Make the list of pages where a link is. */
function makePlaces(places: readonly FoundPlace[], morePlaces: number): HTMLElement | null {
	if (!places.length) return null;
	const hidden = places.slice(MAX_OPEN_PLACES);
	return make(
		"div",
		{ class: "places" },
		make("p", { class: "help" }, "Found on:"),
		make("ul", {}, ...places.slice(0, MAX_OPEN_PLACES).map(makePlace)),
		hidden.length
			? make(
					"details",
					{},
					make("summary", {}, countThings(hidden.length, "more place")),
					make("ul", {}, ...hidden.map(makePlace)),
				)
			: null,
		morePlaces ? make("p", { class: "help" }, `and ${countThings(morePlaces, "more place")}`) : null,
	);
}

/** Make one place: the page, and what the link says there. */
function makePlace({ address, text }: FoundPlace): HTMLElement {
	const linkText = cleanText(text);
	const cut = linkText.length > MAX_LINK_TEXT_LENGTH ? `${linkText.slice(0, MAX_LINK_TEXT_LENGTH)}…` : linkText;
	return make("li", {}, makeLink(address), text.trim() ? make("span", { class: "link-text" }, ` “${cut}”`) : null);
}

import { toSingleLine } from "../lib/format";
import { getSafeHref } from "../lib/url";

/** What can be put into an element. A text only ever becomes text, whatever is in it. Null is left out. */
export type Child = Node | string | null;
/** True sets an attribute without a value; false and null leave it out. */
type Attributes = Readonly<Record<string, string | boolean | null>>;

/** Attributes that would run code, load something or need `makeLink`. */
const REFUSED_ATTRIBUTE_PATTERN = /^(?:on|style$|src|href$)/i;

/**
 * Make an element.
 * @param tag Its name
 * @param attributes Its attributes. Links are made with `makeLink`
 * @param children What is in it
 * @return The element
 */
export function make<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	attributes: Attributes = {},
	...children: Child[]
): HTMLElementTagNameMap[K] {
	const element = document.createElement(tag);
	for (const [name, value] of Object.entries(attributes)) setAttribute(element, name, value);
	element.append(...children.filter((child) => child !== null));
	return element;
}

/**
 * Set or remove an attribute, when it is different.
 * @param element The element
 * @param name The attribute
 * @param value Its value. True is one without a value; false and null remove it
 */
export function setAttribute(element: Element, name: string, value: string | boolean | null): void {
	if (REFUSED_ATTRIBUTE_PATTERN.test(name)) throw new Error(`The attribute ${name} isn't set this way.`);
	const text = value === true ? "" : value;
	if (text === false || text === null) element.removeAttribute(name);
	else if (element.getAttribute(name) !== text) element.setAttribute(name, text);
}

/**
 * Make a button.
 * @param text What it says
 * @param onClick What it does
 * @param className Its look: "" for an ordinary one
 * @return The button
 */
export function makeButton(text: string, onClick: () => void, className = ""): HTMLButtonElement {
	const button = make("button", { type: "button", class: className || null }, text);
	button.addEventListener("click", onClick);
	return button;
}

/**
 * Make a link that opens in a new tab, which can't reach back to this page.
 * @param address Where it leads. It can come from a crawled page
 * @param text What it says. Without it, the address
 * @param className Its look
 * @return The link, or only its text when the address isn't safe to open
 */
export function makeLink(address: string, text = cleanText(address), className = ""): HTMLElement {
	const href = getSafeHref(address);
	const attributes = { class: className || null };
	if (href === null) return make("span", attributes, text);
	const link = make("a", { ...attributes, target: "_blank", rel: "noopener noreferrer" }, text);
	link.href = href;
	return link;
}

/**
 * Make a link to another place in this page.
 * @param hash Such as "#jobs"
 * @param text What it says
 * @param className Its look
 * @return The link
 */
export function makePageLink(hash: `#${string}`, text: string, className = ""): HTMLAnchorElement {
	const link = make("a", { class: className || null }, text);
	link.href = hash;
	return link;
}

/**
 * Put a text on one line, without characters that turn the text around them.
 * @param text A text from a crawled page
 * @return The text, or a word that says there is nothing to see
 */
export function cleanText(text: string): string {
	return toSingleLine(text) || "(empty)";
}

/**
 * Show a text, when it is a different one: a selection and a screen reader's place then stay.
 * @param element Where
 * @param text The text
 */
export function setText(element: Element, text: string): void {
	if (element.textContent !== text) element.textContent = text;
}

/**
 * Show or hide an element.
 * @param element The element
 * @param isShown Whether it is there, for everybody
 */
export function setShown(element: HTMLElement, isShown: boolean): void {
	if (element.hidden === isShown) element.hidden = !isShown;
}

/**
 * Move the keyboard to a heading or another element that isn't a control, so that reading goes on from there.
 * @param element The element
 */
export function focusOn(element: HTMLElement): void {
	element.tabIndex = -1;
	element.focus();
}

/**
 * Put a word in front of a badge's look, such as "Finished" in green.
 * @param badge The badge
 * @param label The word
 * @param tone Its look
 */
export function setBadge(badge: HTMLElement, label: string, tone: string): void {
	setText(badge, label);
	setAttribute(badge, "class", `badge ${tone}`);
}

/**
 * Make a list of numbers with what they count.
 * @param counts The numbers as texts. The look is "" for an ordinary one
 * @return The list
 */
export function makeCounts(counts: readonly (readonly [label: string, value: string, tone: string])[]): HTMLElement {
	const items = counts.map(([label, value, tone]) =>
		make("div", { class: tone || null }, make("dt", {}, label), make("dd", {}, value)),
	);
	return make("dl", { class: "counts" }, ...items);
}

import type { BrokenAnchor } from "../types/report";

import { decodeFragment, getUrlKey, hasFragmentTarget } from "./url";

/** What separates a page's ids when they are kept as one text. HTML can't hold this character. */
const SEPARATOR = "\0";
/** Fragments that single-page apps use as addresses of their own, such as "#/about" and "#!about". */
const APP_ROUTE_PATTERN = /^[/!]/;

/** Links to one part of a page, by the page they are on: its link text. */
type Places = Map<string, string>;

/**
 * AnchorChecker finds links to a part of a page that isn't there. It learns about pages and links in any order.
 */
export class AnchorChecker {
	/**
	 * The ids of each page that was read, joined: 50,000 pages have millions of them, and a set for each page would take
	 * several times the memory.
	 */
	private pages: Map<string, string>;
	/** For an address that redirects, where it leads. */
	private redirects: Map<string, string>;
	/** The links by page, then by fragment. */
	private links: Map<string, Map<string, Places>>;

	/** Create a checker that knows no page or link yet. */
	public constructor() {
		this.pages = new Map<string, string>();
		this.redirects = new Map<string, string>();
		this.links = new Map<string, Map<string, Places>>();
	}

	/**
	 * Add a page that was read.
	 * @param key Its address, as its key
	 * @param ids Where a fragment can lead
	 */
	public addPage(key: string, ids: ReadonlySet<string>): void {
		this.pages.set(key, [...ids].join(SEPARATOR));
	}

	/**
	 * Add an address that leads to a page. Without this, links to a part of it aren't looked up.
	 * @param from The address, as its key
	 * @param to The page, as its key
	 */
	public addRedirect(from: string, to: string): void {
		this.redirects.set(from, to);
	}

	/**
	 * Add a link. One without a fragment, or to a route of a single-page app, needs no check.
	 * @param from The address of the page it is on, as its key
	 * @param url Where it leads
	 * @param text The link's text
	 */
	public addLink(from: string, url: URL, text: string): void {
		// With no ids at all, only what always works does: no fragment, and the top of the page.
		if (hasFragmentTarget(url, new Set()) || APP_ROUTE_PATTERN.test(decodeFragment(url))) return;
		const key = getUrlKey(url);
		const fragments = this.links.get(key) ?? new Map<string, Places>();
		const places = fragments.get(url.hash) ?? new Map<string, string>();
		// The same link in a page's header and footer is one.
		if (!places.has(from)) places.set(from, text);
		fragments.set(url.hash, places);
		this.links.set(key, fragments);
	}

	/**
	 * Find the links that lead to a part that isn't there. Pages that weren't read tell nothing, so links to them aren't
	 * among these.
	 * @return The broken ones, each once
	 */
	public getBroken(): BrokenAnchor[] {
		const broken: BrokenAnchor[] = [];
		for (const [to, fragments] of this.links) {
			const ids = this.pages.get(this.redirects.get(to) ?? to);
			if (ids === undefined) continue;
			const targets = new Set(ids.split(SEPARATOR));
			// Two spellings of one name, such as "#é" and "#%C3%A9", are one part.
			const seen = new Set<string>();
			for (const [hash, places] of fragments) {
				const url = new URL(hash, to);
				if (hasFragmentTarget(url, targets)) continue;
				const fragment = decodeFragment(url);
				for (const [from, text] of places) {
					const id = JSON.stringify([from, fragment]);
					if (seen.has(id)) continue;
					seen.add(id);
					broken.push({ from, to, fragment, text });
				}
			}
		}
		return broken;
	}
}

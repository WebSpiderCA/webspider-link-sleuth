/** An address in a `srcset`. */
type SrcsetLink = {
	url: string;
	/** Where the address starts. */
	start: number;
	/** Where the text after it starts. */
	end: number;
};

/** HTML's white space, and the commas between addresses. */
const SEPARATORS_PATTERN = /[\t\n\f\r ,]*/y;
const ADDRESS_PATTERN = /[^\t\n\f\r ]+/y;

/**
 * Find the addresses in a `srcset` or `imagesrcset` attribute, by the HTML standard's rules ("parse a srcset
 * attribute"). A comma ends an address only at its end, so commas inside one, as in a `data:` address, belong to it.
 * @param srcset The attribute's value
 * @return The addresses in order. One with a size the browser can't read is found too: it is still written there
 */
export function findSrcsetLinks(srcset: string): SrcsetLink[] {
	const links: SrcsetLink[] = [];
	let index = skipSeparators(srcset, 0);
	while (index < srcset.length) {
		ADDRESS_PATTERN.lastIndex = index;
		const text = ADDRESS_PATTERN.exec(srcset)?.[0] ?? "";
		// Not a pattern such as /,+$/: its time grows with the square of a long run of commas.
		let urlLength = text.length;
		while (text[urlLength - 1] === ",") urlLength--;
		const url = text.slice(0, urlLength);
		links.push({ url, start: index, end: index + url.length });
		index += text.length;
		// Without a comma, the sizes follow, up to the next comma.
		if (url === text) index = findSizesEnd(srcset, index);
		index = skipSeparators(srcset, index);
	}
	return links;
}

/** Get the index after the white space and commas at an index. */
function skipSeparators(srcset: string, index: number): number {
	SEPARATORS_PATTERN.lastIndex = index;
	SEPARATORS_PATTERN.exec(srcset);
	return SEPARATORS_PATTERN.lastIndex;
}

/**
 * Find the end of the sizes after an address, such as " 2x". A comma in brackets doesn't end them.
 * @param srcset The attribute's value
 * @param startIndex Where the sizes start
 * @return The index of the comma that ends them, or the length when none does
 */
function findSizesEnd(srcset: string, startIndex: number): number {
	let isInBrackets = false;
	for (let index = startIndex; index < srcset.length; index++) {
		const character = srcset[index];
		if (isInBrackets) isInBrackets = character !== ")";
		else if (character === "(") isInBrackets = true;
		else if (character === ",") return index;
	}
	return srcset.length;
}

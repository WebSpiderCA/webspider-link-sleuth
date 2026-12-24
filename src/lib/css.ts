/** A link in CSS. */
type CssLink = {
	/** The address, with CSS escapes decoded. It can be relative, and of any scheme but `data:`. */
	url: string;
	/** Whether it is an `@import`, so more CSS whatever its extension. */
	isImport: boolean;
	/** Where the address starts, its opening quote included. */
	start: number;
	/** Where the text after the address starts. */
	end: number;
};

/** A string in CSS. */
type CssString = Pick<CssLink, "start" | "end"> & { value: string };

/** Functions in which a string on its own is an address. */
const IMAGE_SET_FUNCTIONS: ReadonlySet<string> = new Set(["image-set", "-webkit-image-set"]);
/** Addresses that name no other file: a part of the same document, or the data itself. */
const NO_FILE_PATTERN = /^(?:#|data:)/i;

/** CSS white space. Its line ends are CR, LF and form feed. */
const WHITESPACE_PATTERN = /[\t\n\f\r ]/;
const NEWLINE_PATTERN = /[\n\f\r]/;
/** What ends a rule without a block, such as `@namespace`. */
const RULE_END_PATTERN = /[;{}]/;
/** Digits, in a number and in an escape. */
const DIGIT_PATTERN = /\d/;
const HEX_DIGIT_PATTERN = /[\da-f]/i;
/** The characters a name can start with, and those it can go on with. */
const NAME_START_PATTERN = /[a-z_\x00\x80-\uffff]/i;
const NAME_PATTERN = /[\w\x00\x80-\uffff-]/;
/** What makes an address without quotes invalid: quotes, "(" and control characters. */
const BAD_URL_PATTERN = /["'(\x01-\x08\x0b\x0e-\x1f\x7f]/;

/** The most hex digits in a CSS escape. */
const MAX_ESCAPE_DIGITS = 6;
/** Unicode's last character. */
const MAX_CODE_POINT = 0x10ffff;
/** What CSS reads in place of an escape that names no character. */
const REPLACEMENT_CHARACTER = "\ufffd";

/**
 * Characters to escape in a string: those that would end it, and "<", so that an address can't close the style element
 * the CSS is in.
 */
const STRING_ESCAPED_PATTERN = /["\\<\x00-\x1f\x7f]/g;

/**
 * Find the links in CSS: a style sheet, or the value of a style attribute.
 * @param css The CSS
 * @return The links in order, without those that name no other file: empty ones, "#…" and "data:…"
 */
export function findCssLinks(css: string): CssLink[] {
	return new CssLinkScanner(css).findLinks();
}

/**
 * Replace links in CSS. Everything else stays as it is, byte for byte.
 * @param css The CSS
 * @param getReplacement Gets each link of findCssLinks and returns its new address, or null to keep it
 * @return The CSS with the new addresses, each written as a string in double quotes
 */
export function replaceCssLinks(css: string, getReplacement: (link: CssLink) => string | null): string {
	let replaced = "";
	let copiedIndex = 0;
	for (const link of findCssLinks(css)) {
		const url = getReplacement(link);
		if (url === null || url === link.url) continue;
		replaced += css.slice(copiedIndex, link.start) + toCssString(url);
		copiedIndex = link.end;
	}
	return replaced + css.slice(copiedIndex);
}

/** Write a text as a CSS string. The space ends the escape, so a hex digit after it isn't read as part of it. */
function toCssString(text: string): string {
	const escaped = text.replace(STRING_ESCAPED_PATTERN, (character) => `\\${character.charCodeAt(0).toString(16)} `);
	return `"${escaped}"`;
}

/**
 * CssLinkScanner reads CSS once from start to end, by the token rules of the CSS Syntax standard (level 3, section 4),
 * and collects the links. It never goes back, so its time grows only with the length of the CSS.
 */
class CssLinkScanner {
	private css: string;
	/** Where the next token starts. */
	private position: number;
	private links: CssLink[];
	/** The names of the functions the position is inside of, innermost last. A plain "(" has the name "". */
	private openFunctions: string[];
	/** Whether the position is in a `@namespace` rule, whose address is only a name that nothing requests. */
	private isInNamespace: boolean;

	/**
	 * Create a scanner for one text.
	 * @param css The CSS
	 */
	public constructor(css: string) {
		this.css = css;
		this.position = 0;
		this.links = [];
		this.openFunctions = [];
		this.isInNamespace = false;
	}

	/**
	 * Read all the CSS. Call it once.
	 * @return The links in order
	 */
	public findLinks(): CssLink[] {
		while (this.position < this.css.length) this.readToken();
		return this.links;
	}

	/** Read one token, or skip one character that means nothing here. */
	private readToken(): void {
		const character = this.css[this.position];
		if (this.css.startsWith("/*", this.position)) {
			this.skipComment();
		} else if (character === '"' || character === "'") {
			const text = this.readString();
			if (text && IMAGE_SET_FUNCTIONS.has(this.openFunctions.at(-1) ?? "")) this.addLink(text, false);
		} else if (character === "@") {
			this.position++;
			if (this.isNameStart()) this.readAtRule();
		} else if (character === "#") {
			// A colour or an id: "#url(" isn't a url().
			this.position++;
			this.readName();
		} else if (DIGIT_PATTERN.test(character)) {
			// A number and its unit: "1url(" isn't a url() either.
			this.skipWhile(DIGIT_PATTERN);
			if (this.isNameStart()) this.readName();
		} else if (this.css.startsWith("<!--", this.position)) {
			this.position += "<!--".length;
		} else if (this.isNameStart()) {
			this.readNameOrFunction(false);
		} else {
			if (character === "(") this.openFunctions.push("");
			if (character === ")") this.openFunctions.pop();
			if (RULE_END_PATTERN.test(character)) this.isInNamespace = false;
			this.position++;
		}
	}

	/** Read the name of an at-rule, and the address when it is an import. The position is after the "@". */
	private readAtRule(): void {
		const name = this.readName().toLowerCase();
		if (name === "import") {
			this.skipWhitespaceAndComments();
			if (this.isQuote()) {
				const text = this.readString();
				if (text) this.addLink(text, true);
			} else if (this.isNameStart()) {
				this.readNameOrFunction(true);
			}
		} else if (name === "namespace") {
			this.isInNamespace = true;
		}
	}

	/**
	 * Read a name, and when it is `url(`, the address in it.
	 * @param isImport Whether it is what an `@import` names
	 */
	private readNameOrFunction(isImport: boolean): void {
		const name = this.readName().toLowerCase();
		if (this.css[this.position] !== "(") return;
		this.position++;
		if (name !== "url") {
			this.openFunctions.push(name);
			return;
		}
		this.skipWhile(WHITESPACE_PATTERN);
		if (!this.isQuote()) {
			this.readUnquotedUrl(isImport);
			return;
		}
		this.openFunctions.push(name);
		const text = this.readString();
		if (text) this.addLink(text, isImport);
	}

	/**
	 * Read the rest of a `url(` without quotes, up to and including its ")". An invalid one is skipped.
	 * @param isImport Whether it is what an `@import` names
	 */
	private readUnquotedUrl(isImport: boolean): void {
		const start = this.position;
		let value = "";
		let copiedIndex = start;
		while (this.position < this.css.length) {
			const character = this.css[this.position];
			if (this.isEscape()) {
				value += this.css.slice(copiedIndex, this.position) + this.readEscape();
				copiedIndex = this.position;
			} else if (character === ")" || WHITESPACE_PATTERN.test(character)) {
				break;
			} else if (character === "\\" || BAD_URL_PATTERN.test(character)) {
				this.skipBadUrl();
				return;
			} else {
				this.position++;
			}
		}
		const end = this.position;
		value += this.css.slice(copiedIndex, end);
		this.skipWhile(WHITESPACE_PATTERN);
		if (this.position < this.css.length && this.css[this.position] !== ")") {
			this.skipBadUrl();
			return;
		}
		this.position++;
		this.addLink({ value, start, end }, isImport);
	}

	/** Skip the rest of an invalid `url(`: everything up to its ")". */
	private skipBadUrl(): void {
		while (this.position < this.css.length) {
			if (this.isEscape()) {
				this.readEscape();
			} else if (this.css[this.position++] === ")") {
				return;
			}
		}
	}

	/**
	 * Read a string from its opening quote.
	 * @return The string, or null when a line end breaks it off. One that the end of the CSS cuts short is valid
	 */
	private readString(): CssString | null {
		const start = this.position;
		const quote = this.css[this.position++];
		let value = "";
		let copiedIndex = this.position;
		while (this.position < this.css.length && this.css[this.position] !== quote) {
			const character = this.css[this.position];
			if (NEWLINE_PATTERN.test(character)) return null;
			if (character !== "\\") {
				this.position++;
				continue;
			}
			value += this.css.slice(copiedIndex, this.position);
			if (this.isEscape() && this.position + 1 < this.css.length) {
				value += this.readEscape();
			} else {
				// A backslash before a line end carries the string on to the next line. One at the very end means nothing.
				this.position++;
				this.skipOneWhitespace();
			}
			copiedIndex = this.position;
		}
		value += this.css.slice(copiedIndex, this.position);
		if (this.position < this.css.length) this.position++;
		return { value, start, end: this.position };
	}

	/**
	 * Read a name.
	 * @return The name with its escapes decoded, or "" when there is none here
	 */
	private readName(): string {
		let name = "";
		let copiedIndex = this.position;
		while (this.position < this.css.length) {
			if (NAME_PATTERN.test(this.css[this.position])) {
				this.position++;
			} else if (this.isEscape()) {
				name += this.css.slice(copiedIndex, this.position) + this.readEscape();
				copiedIndex = this.position;
			} else {
				break;
			}
		}
		return name + this.css.slice(copiedIndex, this.position);
	}

	/**
	 * Read an escape from its backslash: up to six hex digits and one white space, or any one character.
	 * @return The character it stands for
	 */
	private readEscape(): string {
		this.position++;
		const start = this.position;
		while (this.position - start < MAX_ESCAPE_DIGITS && HEX_DIGIT_PATTERN.test(this.css[this.position] ?? "")) {
			this.position++;
		}
		if (this.position > start) {
			const codePoint = parseInt(this.css.slice(start, this.position), 16);
			this.skipOneWhitespace();
			const isSurrogate = codePoint >= 0xd800 && codePoint <= 0xdfff;
			if (codePoint === 0 || isSurrogate || codePoint > MAX_CODE_POINT) return REPLACEMENT_CHARACTER;
			return String.fromCodePoint(codePoint);
		}
		const codePoint = this.css.codePointAt(this.position);
		if (codePoint === undefined) return REPLACEMENT_CHARACTER;
		const character = String.fromCodePoint(codePoint);
		this.position += character.length;
		return character;
	}

	/**
	 * Check whether an escape starts here.
	 * @param index Where to look
	 * @return True for a backslash that isn't before a line end
	 */
	private isEscape(index = this.position): boolean {
		return this.css[index] === "\\" && !NEWLINE_PATTERN.test(this.css[index + 1] ?? "");
	}

	/** Check whether a name starts here. It may start with one hyphen before its first letter, or with two. */
	private isNameStart(): boolean {
		const index = this.css[this.position] === "-" ? this.position + 1 : this.position;
		if (index > this.position && this.css[index] === "-") return true;
		return NAME_START_PATTERN.test(this.css[index] ?? "") || this.isEscape(index);
	}

	/** Check whether a string starts here. */
	private isQuote(): boolean {
		return this.css[this.position] === '"' || this.css[this.position] === "'";
	}

	/** Skip a comment. One that isn't closed goes on to the end. */
	private skipComment(): void {
		const endIndex = this.css.indexOf("*/", this.position + "/*".length);
		this.position = endIndex < 0 ? this.css.length : endIndex + "*/".length;
	}

	/** Skip white space and comments. */
	private skipWhitespaceAndComments(): void {
		this.skipWhile(WHITESPACE_PATTERN);
		while (this.css.startsWith("/*", this.position)) {
			this.skipComment();
			this.skipWhile(WHITESPACE_PATTERN);
		}
	}

	/** Skip one white space, if there is one. CR and LF together are one line end. */
	private skipOneWhitespace(): void {
		if (this.css.startsWith("\r\n", this.position)) this.position += "\r\n".length;
		else if (WHITESPACE_PATTERN.test(this.css[this.position] ?? "")) this.position++;
	}

	/**
	 * Skip characters of one kind.
	 * @param pattern Matches one character of that kind
	 */
	private skipWhile(pattern: RegExp): void {
		while (this.position < this.css.length && pattern.test(this.css[this.position])) this.position++;
	}

	/**
	 * Add a link, unless it names no other file.
	 * @param text The address and where it is
	 * @param isImport Whether it is an `@import`
	 */
	private addLink({ value, start, end }: CssString, isImport: boolean): void {
		const url = value.trim();
		if (!url || this.isInNamespace || NO_FILE_PATTERN.test(url)) return;
		this.links.push({ url, isImport, start, end });
	}
}

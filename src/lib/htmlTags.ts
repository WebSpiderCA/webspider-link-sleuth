import type { DefaultTreeAdapterMap, Token } from "parse5";

import { ErrorCodes, foreignContent, InsertionMode, Parser } from "parse5";

/** An attribute of a tag. */
export type HtmlAttribute = {
	/** Its value, with character references decoded. */
	value: string;
	/** Where it starts: at its name. */
	start: number;
	/** Where the text after it starts. */
	end: number;
};

/** A start tag. */
export type HtmlTag = {
	/** The name in lower case. */
	name: string;
	/** Whether it is a part of SVG or MathML. The `<svg>` tag itself isn't, nor is HTML inside a `<foreignObject>`. */
	isForeign: boolean;
	isInTemplate: boolean;
	/** Whether it is in a page's `<frameset>` or after it, where browsers drop every tag but frames. */
	isInFrameset: boolean;
	start: number;
	/** Where the text after the tag starts. */
	end: number;
	/** The attributes by name, in lower case. When a name is there twice, browsers use the first. */
	attributes: Map<string, HtmlAttribute>;
	/** Where the names of attributes end whose name was there before. They only count when the first is removed. */
	duplicateNameEnds: number[];
	/** Where the next tag starts. Up to there is the text of a `<style>` or a `<noscript>`. */
	textEnd: number;
	/** That text with character references decoded. Only for a foreign `<style>`: elsewhere there are none in it. */
	text: string;
};

/** An equals sign, with HTML's white space before it. */
const EQUALS_SIGN_PATTERN = /^[\t\n\f\r ]*=/;
/** Where the parser is once a page turned out to be one of frames. */
const FRAMESET_MODES: ReadonlySet<InsertionMode> = new Set([
	InsertionMode.IN_FRAMESET,
	InsertionMode.AFTER_FRAMESET,
	InsertionMode.AFTER_AFTER_FRAMESET,
]);

/**
 * TagReader is `parse5`'s parser, which also keeps every start tag as it is read. The parser knows what is a tag and
 * what is text; its tree isn't used, because it leaves out tags that Chrome keeps, such as an image in a `<select>`.
 */
class TagReader extends Parser<DefaultTreeAdapterMap> {
	private html: string;
	private tags: HtmlTag[];
	/** The tag whose text is being read, until the next tag. */
	private currentTag: HtmlTag | null;
	/** The duplicate attributes of the tag that is being read. */
	private duplicateNameEnds: number[];

	/**
	 * Create a reader for one page.
	 * @param html The page
	 * @param isScriptingOn Whether a `<noscript>` is only text
	 */
	public constructor(html: string, isScriptingOn: boolean) {
		super({
			sourceCodeLocationInfo: true,
			scriptingEnabled: isScriptingOn,
			onParseError: ({ code, startOffset }) => {
				if (code === ErrorCodes.duplicateAttribute) this.duplicateNameEnds.push(startOffset);
			},
		});
		this.html = html;
		this.tags = [];
		this.currentTag = null;
		this.duplicateNameEnds = [];
	}

	/**
	 * Read the whole page. Call it once.
	 * @return Its start tags in order
	 */
	public readAll(): HtmlTag[] {
		this.tokenizer.write(this.html, true);
		this.endText(this.html.length);
		return this.tags;
	}

	/** Keep a start tag, before the parser changes the names in it. */
	public override onStartTag(token: Token.TagToken): void {
		const location = token.location!;
		this.endText(location.startOffset);
		const attributes = new Map<string, HtmlAttribute>();
		for (const { name, value } of token.attrs) {
			const place = location.attrs?.[name];
			if (!place) continue;
			const { startOffset: start, endOffset } = place;
			// Without a value, `parse5` ends it at its name. An equals sign after that is still its own.
			const isOnlyName = endOffset - start === name.length;
			const equalsSign = isOnlyName ? EQUALS_SIGN_PATTERN.exec(this.html.slice(endOffset, location.endOffset)) : null;
			attributes.set(name, { value, start, end: endOffset + (equalsSign?.[0].length ?? 0) });
		}
		// A tag such as <div> ends the SVG it is in, and one in a <foreignObject> is HTML again.
		const isForeign = this.shouldProcessStartTagTokenInForeignContent(token) && !foreignContent.causesExit(token);
		this.currentTag = {
			name: token.tagName,
			isForeign,
			isInTemplate: this.openElements.tmplCount > 0,
			isInFrameset: FRAMESET_MODES.has(this.insertionMode),
			start: location.startOffset,
			end: location.endOffset,
			attributes,
			duplicateNameEnds: this.duplicateNameEnds,
			textEnd: location.endOffset,
			text: "",
		};
		this.tags.push(this.currentTag);
		this.duplicateNameEnds = [];
		// Only in SVG and MathML does "/>" end the element, so that the text after it isn't its own.
		if (token.selfClosing && isForeign) this.currentTag = null;
		super.onStartTag(token);
	}

	/** End the text before an end tag. */
	public override onEndTag(token: Token.TagToken): void {
		this.endText(token.location!.startOffset);
		this.duplicateNameEnds = [];
		super.onEndTag(token);
	}

	/** Keep text. */
	public override onCharacter(token: Token.CharacterToken): void {
		this.addText(token);
		super.onCharacter(token);
	}

	/** Keep white space, which the parser gets apart from other text. */
	public override onWhitespaceCharacter(token: Token.CharacterToken): void {
		this.addText(token);
		super.onWhitespaceCharacter(token);
	}

	/** Add text to a foreign `<style>`. */
	private addText({ chars }: Token.CharacterToken): void {
		if (this.currentTag?.name === "style" && this.currentTag.isForeign) this.currentTag.text += chars;
	}

	/** Note where the current tag's text ends. */
	private endText(end: number): void {
		if (this.currentTag) this.currentTag.textEnd = end;
		this.currentTag = null;
	}
}

/**
 * Find the start tags in HTML. What looks like a tag in a comment, a script or a `<textarea>` is text.
 * @param html The page, without a byte order mark
 * @param isScriptingOn Whether to read it as a browser that runs scripts: a `<noscript>` is then only text
 * @return The tags in order, with their places in the text
 */
export function readTags(html: string, isScriptingOn = true): HtmlTag[] {
	return new TagReader(html, isScriptingOn).readAll();
}

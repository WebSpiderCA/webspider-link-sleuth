import type { BrowserContext, Page, Response } from "playwright-core";

export type BrowserKind = "chrome" | "edge" | "chromium";

/** A browser installed on this computer. */
export type FoundBrowser = {
	kind: BrowserKind;
	/** Its name to show, such as "Google Chrome". */
	name: string;
	/** Its program file. */
	path: string;
};

export type BrowserCookie = { name: string; value: string };

/** A user name and password for HTTP authentication. Only the origin, such as "https://example.com", gets them. */
export type HttpLogin = { origin: string; username: string; password: string };

/** How to start the browser for a crawl. What is left out is off, or as Chrome has it. */
export type BrowserLaunchOptions = {
	/** The program, from `getBrowserPath` or `findBrowsers`. Never one named in a web request. */
	browserPath: string;
	/** The addresses the crawl starts from. The cookies are set for their origins. */
	startUrls: readonly URL[];
	/** Says which addresses belong to the site being checked: only those get `headers`. */
	isOwnUrl: (url: URL) => boolean;
	headers?: Readonly<Record<string, string>>;
	cookies?: readonly BrowserCookie[];
	/** What the browser answers when that origin asks who it is. Then it doesn't use its cache. */
	login?: HttpLogin;
	/** Replaces the whole user agent. */
	userAgent?: string;
	/** Such as "en-US". It sets the Accept-Language header too. */
	locale?: string;
	/** A folder that keeps logins from run to run. Without it, the browser starts empty and forgets everything. */
	profileDir?: string;
	hasWindow?: boolean;
	ignoreHttpsErrors?: boolean;
	/** Stop pages from loading images, video, sound and fonts. */
	blockMedia?: boolean;
	/** The longest wait for the browser to start, and for each request, in milliseconds. */
	timeoutMs?: number;
	/** Cancels the crawl. */
	signal?: AbortSignal;
};

/** A running browser. */
export type BrowserSession = {
	context: BrowserContext;
	/**
	 * Open a page that sends the user's `--header` values. One from `context.newPage` doesn't.
	 * @return A promise that resolves to the page
	 */
	newPage: () => Promise<Page>;
	/** What the browser, and requests made with `context.request`, call themselves. */
	userAgent: string;
	/**
	 * Get the user's `--header` values for a request made outside a page, with `context.request`.
	 * @param url The address to request
	 * @return The headers, none when the address isn't on the site being checked
	 */
	getOwnHeaders: (url: URL) => Record<string, string>;
	/** Whether the browser still runs. When it doesn't, a failed page says nothing about the site. */
	isRunning: () => boolean;
	/**
	 * End the browser and everything in it. Calling it again gives the same promise.
	 * @return A promise that resolves when the browser is gone, and rejects when it wouldn't close
	 */
	close: () => Promise<void>;
};

/** A step on the way to a page. Its address is a key too. */
export type RedirectHop = { url: string; status: number };

/** What came back for an address opened in a page. */
export type PageLoad = {
	/** The address that answered last, as its key (`getUrlKey`): without a fragment, or a user name and password. */
	finalUrl: string;
	status: number;
	/** Names are in lower case. */
	headers: Record<string, string>;
	/** Such as "text/html". Empty when it is unknown. */
	contentType: string;
	/** Every step before `finalUrl`: redirects, and pages that sent the browser on by themselves. */
	redirects: RedirectHop[];
	/** Whether the page now shows it as HTML, so that its links can be read. */
	isHtml: boolean;
	/** False when a part of the page, such as an image, was still loading when the time ran out, or was given up. */
	isComplete: boolean;
	/**
	 * Whether the end of the page's HTML is missing. Chrome stops reading a page as soon as a script in it goes to another
	 * address, also when that is a file to download. A visitor doesn't see the rest either.
	 */
	isCutOff: boolean;
	/** Check whether the page still shows this answer. When it doesn't, it has sent the browser on since. */
	isShown: () => boolean;
	response: Response;
};

/** A page to visit, a file the page uses, or a page shown inside it. */
export type PageLinkKind = "link" | "asset" | "frame";

/** Where in the page a link or a style is. */
type PagePlace = {
	/** What relative addresses are relative to. */
	base: string;
	/** The address of the document it is in: the page's, or a frame's. */
	frameUrl: string;
};

export type PageLink = PagePlace & {
	/** The address as written, without the white space around it. */
	raw: string;
	kind: PageLinkKind;
	/** The element, and the attribute when it isn't the usual one: "a", "img", "img:srcset". */
	tag: string;
	/** What a person would call the link. Empty when there is nothing. */
	text: string;
	/** The `rel` of a `link` element, in lower case. Empty for other elements. */
	rel: string;
};

export type PageStyle = PagePlace & {
	css: string;
	/** Whether it is a `style` attribute rather than a `style` element. */
	isAttribute: boolean;
};

/** `error` is one line without secrets, ready to show. */
export type UnreadableFrame = { url: string; error: string };

/** What a page holds, frames and open shadow roots included. */
export type ExtractedPage = {
	/** The address of the document that was read, as the browser shows it: a script can change it. */
	url: string;
	title: string;
	/** Whether a `<meta name="robots">` asks search engines to leave the page out. */
	isNoindex: boolean;
	/** The address the page calls its main one, as its key, or null when it names none that can be read. */
	canonicalUrl: string | null;
	/** What the page's relative addresses are relative to, a `base` element included. */
	baseUrl: string;
	links: PageLink[];
	styles: PageStyle[];
	/** Where a `#fragment` can lead: the ids and anchor names of the main document. */
	ids: Set<string>;
	/** Frames whose links are missing here. Their own addresses are still in `links`. */
	unreadableFrames: UnreadableFrame[];
};

import type { HttpLogin } from "../types/browser";
import type { CrawlOptions } from "../types/crawl";

import { redactText } from "./redact";
import { getUrlKey, isSameSite, parseHttpUrl } from "./url";
import { compileUrlFilter } from "./urlFilter";

/** What many sites put before their name, or leave out: both lead to the same site. */
const WWW_PREFIX = "www.";

type ScopeOptions = Pick<CrawlOptions, "startUrls" | "include" | "exclude" | "sameDomain">;

/**
 * Read the start addresses and filters of a crawl.
 * @param options The crawl's settings
 * @return The scope. It throws when an address or a filter is wrong, so call it before anything else
 */
export function parseCrawlScope(options: ScopeOptions): CrawlScope {
	const urls = options.startUrls.map((raw) => {
		const url = parseHttpUrl(raw);
		if (!url) {
			const address = redactText(raw);
			throw new Error(`The start address "${address}" isn't a web address. It must start with http:// or https://.`);
		}
		return url;
	});
	if (urls.length === 0) throw new Error("There is no start address. Give at least one.");
	const passesFilter = compileUrlFilter(options.include, options.exclude);
	return new CrawlScope([...new Set(urls.map(getUrlKey))], findLogin(urls), passesFilter, options.sameDomain);
}

/**
 * CrawlScope knows where a crawl starts, and which addresses belong to the site it is about.
 */
export class CrawlScope {
	private startKeys: ReadonlySet<string>;
	private login: HttpLogin | undefined;
	private passesFilter: (url: URL) => boolean;
	private sameDomain: boolean;
	/** The addresses whose hosts are the site: the start addresses, and where they led. */
	private siteUrls: URL[];

	/**
	 * Create the scope. `parseCrawlScope` does it from a crawl's settings.
	 * @param startKeys The start addresses, as their keys
	 * @param login The site's login, when a start address has one
	 * @param passesFilter Says whether `--include` and `--exclude` let an address through
	 * @param sameDomain Whether hosts below a start address's host belong to the site too
	 */
	public constructor(
		startKeys: readonly string[],
		login: HttpLogin | undefined,
		passesFilter: (url: URL) => boolean,
		sameDomain: boolean,
	) {
		this.startKeys = new Set(startKeys);
		this.login = login;
		this.passesFilter = passesFilter;
		this.sameDomain = sameDomain;
		this.siteUrls = startKeys.map((key) => new URL(key));
	}

	/** Get the start addresses, each once, without user names and passwords. */
	public getStartUrls(): URL[] {
		return [...this.startKeys].map((key) => new URL(key));
	}

	/** Check whether the user gave an address to start from. */
	public isStart(url: URL): boolean {
		return this.startKeys.has(getUrlKey(url));
	}

	/** Get the user name and password for the site, or undefined when no start address has them. */
	public getLogin(): HttpLogin | undefined {
		return this.login;
	}

	/**
	 * Check whether an address belongs to the site.
	 * @param url The address
	 * @return True when it does
	 */
	public isOwnUrl(url: URL): boolean {
		return isSameSite(url, this.siteUrls, this.sameDomain);
	}

	/**
	 * Check whether the user's filters leave an address out.
	 * @param url The address
	 * @return True when they do. Never for a start address
	 */
	public isExcluded(url: URL): boolean {
		return !this.isStart(url) && !this.passesFilter(url);
	}

	/**
	 * Take the host a start address leads to for the site as well, when it is the same name with or without "www.".
	 * Otherwise a crawl of example.com that is sent on to www.example.com would end there.
	 * @param startUrl The start address
	 * @param finalUrl Where it led
	 * @return True when that belongs to the site, now or already
	 */
	public followStart(startUrl: URL, finalUrl: URL): boolean {
		if (this.isOwnUrl(finalUrl)) return true;
		if (removeWww(startUrl.hostname) !== removeWww(finalUrl.hostname)) return false;
		this.siteUrls.push(finalUrl);
		return true;
	}
}

/**
 * Find the login in the start addresses.
 * @param urls The start addresses
 * @return The login, or undefined when there is none. It throws when there are several, which the browser can't use
 */
function findLogin(urls: readonly URL[]): HttpLogin | undefined {
	const logins = urls
		.filter((url) => url.username || url.password)
		.map((url) => ({ origin: url.origin, username: decode(url.username), password: decode(url.password) }));
	const [login] = logins;
	const isSame = (other: HttpLogin): boolean =>
		other.origin === login.origin && other.username === login.username && other.password === login.password;
	if (!logins.every(isSame)) {
		throw new Error("The start addresses have more than one login. Check the sites one at a time.");
	}
	return login;
}

/** Decode a user name or password from an address. One that isn't encoded properly is taken as it is. */
function decode(text: string): string {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
}

/** Remove "www." from the start of a host name. */
function removeWww(hostname: string): string {
	return hostname.startsWith(WWW_PREFIX) ? hostname.slice(WWW_PREFIX.length) : hostname;
}

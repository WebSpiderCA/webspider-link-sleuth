import { isIPv4 } from "node:net";

/** The scheme whose requests get `Secure` cookies, and the hosts that get them without it, as in Chrome: this computer. */
const SECURE_PROTOCOL = "https:";
const LOCAL_HOST_PATTERN = /^(?:(?:.+\.)?localhost|127(?:\.\d+){3}|\[::1\])$/;
/** A `Max-Age` that counts: whole seconds. */
const SECONDS_PATTERN = /^-?\d+$/;

/** A cookie set on the way to an address, and which addresses get it. */
export type RedirectCookie = {
	name: string;
	value: string;
	host: string;
	/** Whether hosts below `host` don't get it: no `Domain` was given. */
	isHostOnly: boolean;
	path: string;
	isSecure: boolean;
	/** Whether it has ended already, which is how a site deletes a cookie. */
	isExpired: boolean;
};

/**
 * Read the cookies an answer sets. Some sites send the browser round until it brings one back.
 * @param header The answer's `Set-Cookie` headers, one a line
 * @param url The address that answered
 * @return The cookies, without those a browser refuses: for a host the answer can't speak for, or `Secure` over http
 */
export function parseSetCookies(header: string, url: URL): RedirectCookie[] {
	return header.split("\n").flatMap((line) => {
		const [pair, ...attributes] = line.split(";").map(splitPair);
		const { name, value } = pair;
		if (!name || value === null) return [];
		const values = new Map(attributes.map((attribute) => [attribute.name.toLowerCase(), attribute.value]));
		const domain = (values.get("domain") ?? "").replace(/^\./, "").toLowerCase();
		if (domain && !isDomainAllowed(domain, url.hostname)) return [];
		const isSecure = values.has("secure");
		if (isSecure && !isSecureUrl(url)) return [];
		const path = values.get("path") ?? "";
		return [
			{
				name,
				value,
				host: domain || url.hostname,
				isHostOnly: !domain,
				path: path.startsWith("/") ? path : getFolder(url.pathname),
				isSecure,
				isExpired: isExpired(values.get("max-age") ?? "", values.get("expires") ?? ""),
			},
		];
	});
}

/**
 * Bring the cookies for an address up to date with those set on the way to it.
 * @param cookies The browser's cookies for the address, name to value. It gets the new ones, and loses the deleted ones
 * @param setCookies The cookies set on the way, in order. Those for other addresses are left out
 * @param url The address
 */
export function updateCookies(cookies: Map<string, string>, setCookies: readonly RedirectCookie[], url: URL): void {
	for (const cookie of setCookies) {
		if (!isCookieFor(cookie, url)) continue;
		if (cookie.isExpired) cookies.delete(cookie.name);
		else cookies.set(cookie.name, cookie.value);
	}
}

/** Check whether a request for an address gets a cookie (RFC 6265, section 5.4). */
function isCookieFor({ host, isHostOnly, path, isSecure }: RedirectCookie, url: URL): boolean {
	const isHost = url.hostname === host || (!isHostOnly && url.hostname.endsWith(`.${host}`));
	const isPath = url.pathname === path || url.pathname.startsWith(path.endsWith("/") ? path : `${path}/`);
	return isHost && isPath && (!isSecure || isSecureUrl(url));
}

/**
 * Check whether a host may set cookies for a domain: its own name, or one above it that isn't a whole ending (com). An
 * IP address has none above it.
 */
function isDomainAllowed(domain: string, hostname: string): boolean {
	return hostname === domain || (domain.includes(".") && hostname.endsWith(`.${domain}`) && !isIPv4(hostname));
}

/** Check whether an address can set and get `Secure` cookies. */
function isSecureUrl({ protocol, hostname }: URL): boolean {
	return protocol === SECURE_PROTOCOL || LOCAL_HOST_PATTERN.test(hostname);
}

/** Check whether a cookie has ended. `Max-Age` wins over `Expires`; one that can't be read doesn't count. */
function isExpired(maxAge: string, expires: string): boolean {
	return SECONDS_PATTERN.test(maxAge) ? Number(maxAge) <= 0 : Date.parse(expires) <= Date.now();
}

/** Get the path of a cookie that doesn't give one: the folder of the address that set it. */
function getFolder(pathname: string): string {
	return pathname.slice(0, pathname.lastIndexOf("/")) || "/";
}

/** Split "name=value". The value is null when there is no "=". */
function splitPair(text: string): { name: string; value: string | null } {
	const separator = text.indexOf("=");
	if (separator === -1) return { name: text.trim(), value: null };
	return { name: text.slice(0, separator).trim(), value: text.slice(separator + 1).trim() };
}

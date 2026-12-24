import type { UrlStatus } from "../types/report";
import type { MxRecord } from "node:dns";

import { Resolver } from "node:dns/promises";
import { domainToASCII } from "node:url";

import { waitWithTimeout } from "./cancel";
import { getErrorMessage } from "./errors";
import { isRecord } from "./typeGuards";

/** The most mail servers to name in a report. */
const MAX_MX_RECORDS = 5;
/** The longest wait for one lookup, and how often Node asks again within it. */
const DNS_TIMEOUT_MS = 5000;
const DNS_TRIES = 2;
/** The answers that say something about the domain: it has no such record, or isn't there. Others are failures. */
const NO_RECORD_CODE = "ENODATA";
const NO_DOMAIN_CODE = "ENOTFOUND";

/** The parts of a mail link that hold addresses, besides the one before the "?" (RFC 6068, section 2). */
const ADDRESS_FIELDS: ReadonlySet<string> = new Set(["to", "cc", "bcc"]);
/**
 * What may stand before the "@": what browsers allow in an e-mail field (the HTML standard's "valid e-mail address"),
 * letters of other languages too, or a text in quotes.
 */
const LOCAL_PART_PATTERN = /^(?:[a-z\d.!#$%&'*+/=?^_`{|}~\u0080-\uffff-]+|"[^"\r\n]+")$/i;
/** The longest part before the "@" (RFC 5321, section 4.5.3.1.1). */
const MAX_LOCAL_PART_LENGTH = 64;
/** A host name with at least one dot, as DNS writes it. */
const DOMAIN_PATTERN = /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i;

/** What looks up domains. Node's `Resolver` is one. */
export type MailResolver = {
	resolveMx: (domain: string) => Promise<Array<Pick<MxRecord, "exchange" | "priority">>>;
	resolve4: (domain: string) => Promise<string[]>;
	resolve6: (domain: string) => Promise<string[]>;
};

type MailCheckerOptions = {
	/** Looks up the domains. Without it, only the form of an address is checked. */
	resolver?: MailResolver;
	/** The longest wait for one lookup, in milliseconds. */
	timeoutMs?: number;
	/** Cancels the crawl. */
	signal?: AbortSignal;
};

/** What came of a mail link. */
export type MailResult = {
	/** "unchecked" when a lookup failed: that says nothing about the address. */
	status: Extract<UrlStatus, "ok" | "broken" | "unchecked">;
	error: string | null;
	/** The mail servers, when they were looked up and there are any. */
	mx?: string[];
};

/**
 * Create what looks up domains with this computer's DNS servers.
 * @return The resolver
 */
export function createMailResolver(): MailResolver {
	return new Resolver({ timeout: DNS_TIMEOUT_MS / DNS_TRIES, tries: DNS_TRIES });
}

/**
 * MailChecker checks mail links: the form of each address, and whether its domain takes mail. It never contacts a mail
 * server.
 */
export class MailChecker {
	private resolver: MailResolver | undefined;
	private timeoutMs: number;
	private signal: AbortSignal | undefined;
	/** The outcome for each domain, shared by all its addresses. */
	private domains: Map<string, Promise<MailResult>>;

	/**
	 * Create the checker for one crawl.
	 * @param options What looks up the domains, the time limit, and what cancels the crawl
	 */
	public constructor({ resolver, timeoutMs = DNS_TIMEOUT_MS, signal }: MailCheckerOptions = {}) {
		this.resolver = resolver;
		this.timeoutMs = timeoutMs;
		this.signal = signal;
		this.domains = new Map<string, Promise<MailResult>>();
	}

	/**
	 * Check a mail link.
	 * @param url The mailto address
	 * @return A promise that resolves to what came of it, and rejects only when the crawl is cancelled
	 */
	public async check(url: URL): Promise<MailResult> {
		// "mailto://someone@example.com" names a server, and no mail address.
		if (url.host) return { status: "broken", error: 'There is a "//" before the mail address' };
		const addresses = getAddresses(url);
		// "mailto:?subject=…" is how a page lets people send its address to somebody. An empty "mailto:" is a mistake.
		if (addresses.length === 0) {
			return url.search ? { status: "ok", error: null } : { status: "broken", error: "There is no mail address" };
		}
		const domains = new Set<string>();
		for (const address of addresses) {
			const domain = findDomain(address);
			if (!domain) return { status: "broken", error: `Not a valid mail address: ${address}` };
			domains.add(domain);
		}
		const { resolver } = this;
		if (!resolver) return { status: "ok", error: null };

		const results = await Promise.all([...domains].map((domain) => this.checkDomain(domain, resolver)));
		const mx = results.flatMap((result) => result.mx ?? []).slice(0, MAX_MX_RECORDS);
		const worst =
			results.find((result) => result.status === "broken") ?? results.find((result) => result.status !== "ok");
		return { status: worst?.status ?? "ok", error: worst?.error ?? null, ...(mx.length > 0 && { mx }) };
	}

	/**
	 * Check whether a domain takes mail, looking it up the first time.
	 * @param domain The domain
	 * @param resolver Looks it up
	 * @return A promise that resolves to the outcome
	 */
	private checkDomain(domain: string, resolver: MailResolver): Promise<MailResult> {
		let result = this.domains.get(domain);
		if (!result) {
			result = this.lookUpDomain(domain, resolver);
			this.domains.set(domain, result);
		}
		return result;
	}

	/**
	 * Look up a domain's mail servers, or else its address: mail then goes there (RFC 5321, section 5.1).
	 * @param domain The domain
	 * @param resolver Looks them up
	 * @return A promise that resolves to the outcome
	 */
	private async lookUpDomain(domain: string, resolver: MailResolver): Promise<MailResult> {
		try {
			const records = await this.lookUp(resolver, domain, "resolveMx");
			const mx = records
				.filter(({ exchange }) => exchange && exchange !== ".")
				.sort((a, b) => a.priority - b.priority)
				.map(({ priority, exchange }) => `${priority} ${exchange}`);
			if (mx.length > 0) return { status: "ok", error: null, mx };
			// One empty name means "no mail here" (RFC 7505).
			if (records.length > 0) return { status: "broken", error: `${domain} doesn't take mail` };
			const addresses = [
				...(await this.lookUp(resolver, domain, "resolve4")),
				...(await this.lookUp(resolver, domain, "resolve6")),
			];
			if (addresses.length > 0) return { status: "ok", error: null };
			return { status: "broken", error: `${domain} has no mail server` };
		} catch (err) {
			this.signal?.throwIfAborted();
			if (getCode(err) === NO_DOMAIN_CODE) return { status: "broken", error: `There is no domain ${domain}` };
			return {
				status: "unchecked",
				error: `The mail server of ${domain} couldn't be looked up: ${getErrorMessage(err)}`,
			};
		}
	}

	/**
	 * Look up one kind of record.
	 * @param resolver Looks it up
	 * @param domain The domain
	 * @param method The resolver's method for that kind
	 * @return A promise that resolves to the records, none when the domain has none. It rejects when the lookup fails or
	 * takes too long, and when there is no such domain
	 */
	private async lookUp<M extends keyof MailResolver>(
		resolver: MailResolver,
		domain: string,
		method: M,
	): Promise<Awaited<ReturnType<MailResolver[M]>>> {
		type Records = Awaited<ReturnType<MailResolver[M]>>;
		const looking = resolver[method](domain) as Promise<Records>;
		try {
			return await waitWithTimeout(looking, this.timeoutMs, "No answer in time", this.signal);
		} catch (err) {
			if (getCode(err) === NO_RECORD_CODE) return [] as unknown as Records;
			throw err;
		}
	}
}

/**
 * Get the addresses in a mail link.
 * @param url The mailto address
 * @return The addresses, decoded
 */
function getAddresses(url: URL): string[] {
	const fields = url.search.slice(1).split("&");
	const lists = fields.flatMap((field) => {
		const [name, ...value] = field.split("=");
		return ADDRESS_FIELDS.has(name.toLowerCase()) ? [value.join("=")] : [];
	});
	// Split before decoding: an encoded comma is part of an address.
	return [url.pathname, ...lists]
		.flatMap((list) => list.split(","))
		.map((address) => decodeAddress(address).trim())
		.filter(Boolean);
}

/** Decode an address in a mail link, where "+" is itself and not a space. */
function decodeAddress(text: string): string {
	try {
		return decodeURIComponent(text);
	} catch {
		// A "%" that starts no escape. The check of the form tells what is wrong with it.
		return text;
	}
}

/**
 * Find the domain of a mail address, checking the address's form.
 * @param address The address
 * @return The domain as DNS writes it, or null when the address isn't valid
 */
function findDomain(address: string): string | null {
	const separator = address.lastIndexOf("@");
	const localPart = address.slice(0, Math.max(separator, 0));
	if (localPart.length > MAX_LOCAL_PART_LENGTH || !LOCAL_PART_PATTERN.test(localPart)) return null;
	const domain = domainToASCII(address.slice(separator + 1));
	return DOMAIN_PATTERN.test(domain) ? domain : null;
}

/** Get the code of a failed lookup, or "" when it has none. */
function getCode(err: unknown): string {
	return isRecord(err) ? String(err.code ?? "") : "";
}

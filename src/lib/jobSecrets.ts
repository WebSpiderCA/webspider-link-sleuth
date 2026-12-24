import type { CrawlOptions } from "../types/crawl";

import { decodePercent, parseHttpUrl } from "./url";

const REDACTED = "<SECRET>";
/** A shorter value, such as "1", is in too many ordinary texts to look for. */
const MIN_SECRET_LENGTH = 4;

type SecretOptions = Pick<CrawlOptions, "startUrls" | "userAgent" | "headers" | "cookies">;

/**
 * Make what takes a job's own secrets out of a text. The log's redaction goes by names such as "password"; this one knows
 * the values, whatever they are called.
 * @param options The job's settings
 * @return A function that replaces each secret value in a text
 */
export function createSecretHider(options: SecretOptions): (text: string) => string {
	const passwords = options.startUrls.flatMap((address) => {
		const password = parseHttpUrl(address)?.password ?? "";
		return [password, decodePercent(password)];
	});
	const values = [
		...passwords,
		...Object.values(options.headers),
		...options.cookies.map(({ value }) => value),
		options.userAgent ?? "",
	];
	// The longest first: one secret can be a part of another.
	const secrets = [...new Set(values)]
		.filter((value) => value.length >= MIN_SECRET_LENGTH)
		.sort((a, b) => b.length - a.length);
	return (text) => secrets.reduce((shown, secret) => shown.replaceAll(secret, REDACTED), text);
}

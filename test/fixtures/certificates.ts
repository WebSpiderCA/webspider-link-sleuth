import type { KeyObject } from "node:crypto";

import { generateKeyPairSync, randomBytes, sign } from "node:crypto";

/** The tags of DER, the binary form of a certificate (X.690), as far as they are used here. */
const BOOLEAN = 0x01;
const INTEGER = 0x02;
const BIT_STRING = 0x03;
const OCTET_STRING = 0x04;
const OBJECT_ID = 0x06;
const UTF8_STRING = 0x0c;
const UTC_TIME = 0x17;
const SEQUENCE = 0x30;
const SET = 0x31;
/** The fields of a certificate that are told by a number, and a host name in its list of names (RFC 5280). */
const VERSION_FIELD = 0xa0;
const EXTENSIONS_FIELD = 0xa3;
const DNS_NAME = 0x82;
/** Object identifiers, in the form DER has them. */
const ECDSA_WITH_SHA256 = "2a8648ce3d040302";
const COMMON_NAME = "550403";
const BASIC_CONSTRAINTS = "551d13";
const SUBJECT_ALT_NAME = "551d11";

/** The largest length DER writes in one byte. In a longer form, the first byte says how many bytes follow. */
const MAX_SHORT_LENGTH = 0x7f;
const LONG_LENGTH_FLAG = 0x80;
/** Version 3, which has extensions. It counts from 0. */
const VERSION = Buffer.from([2]);
const TRUE = Buffer.from([0xff]);
/** A bit string starts with how many bits at its end don't count. */
const NO_UNUSED_BITS = Buffer.from([0]);
const SERIAL_BYTES = 8;
const PEM_LINE_PATTERN = /.{1,64}/g;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Every certificate starts this long ago, so that one can have ended already. */
const START_DAYS = -30;
const END_DAYS = 30;

/** A name with its keys: what a certificate is for, and what signs one. */
type Identity = { name: string; publicKey: KeyObject; privateKey: KeyObject };

/** What a site's server needs for https: its certificate and private key, as text. */
export type SiteCertificate = { cert: string; key: string };

type SiteOptions = {
	/**
	 * Who signed it: the root; the one between, whose own certificate the site doesn't send, so that its chain is
	 * incomplete; or the site itself.
	 */
	issuer?: "root" | "middle" | "site";
	/** The host name it is for. */
	host?: string;
	/** When it ends, in days from now. */
	endDays?: number;
};

/** Makes certificates for one test. No key is ever saved. */
export type TestAuthority = {
	/** The certificate to trust. */
	rootCert: string;
	makeSite: (options?: SiteOptions) => SiteCertificate;
};

/**
 * Make an authority that signs certificates for fixture sites.
 * @return The authority
 */
export function makeTestAuthority(): TestAuthority {
	const root = makeIdentity("Test root");
	const middle = makeIdentity("Test middle");
	return {
		rootCert: makeCertificate(root, root, null, END_DAYS),
		makeSite: ({ issuer = "root", host = "localhost", endDays = END_DAYS } = {}) => {
			const site = makeIdentity("Test site");
			const cert = makeCertificate(site, { root, middle, site }[issuer], host, endDays);
			return { cert, key: site.privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
		},
	};
}

/** Make keys for a name. */
function makeIdentity(name: string): Identity {
	return { name, ...generateKeyPairSync("ec", { namedCurve: "P-256" }) };
}

/**
 * Make a certificate (RFC 5280, section 4.1).
 * @param subject Who it is for
 * @param issuer Who signs it
 * @param host The host name of a site, or null for one that signs others
 * @param endDays When it ends, in days from now
 * @return The certificate in PEM
 */
function makeCertificate(subject: Identity, issuer: Identity, host: string | null, endDays: number): string {
	const algorithm = encode(SEQUENCE, encodeId(ECDSA_WITH_SHA256));
	const extension =
		host === null
			? encode(
					SEQUENCE,
					encodeId(BASIC_CONSTRAINTS),
					encode(BOOLEAN, TRUE),
					encode(OCTET_STRING, encode(SEQUENCE, encode(BOOLEAN, TRUE))),
				)
			: encode(
					SEQUENCE,
					encodeId(SUBJECT_ALT_NAME),
					encode(OCTET_STRING, encode(SEQUENCE, encode(DNS_NAME, Buffer.from(host)))),
				);
	const content = encode(
		SEQUENCE,
		encode(VERSION_FIELD, encode(INTEGER, VERSION)),
		// A number that starts with a 1 bit would be negative.
		encode(INTEGER, Buffer.from([1]), randomBytes(SERIAL_BYTES)),
		algorithm,
		encodeName(issuer.name),
		encode(SEQUENCE, encodeTime(START_DAYS), encodeTime(endDays)),
		encodeName(subject.name),
		subject.publicKey.export({ type: "spki", format: "der" }),
		encode(EXTENSIONS_FIELD, encode(SEQUENCE, extension)),
	);
	const signature = sign("sha256", content, issuer.privateKey);
	const text = encode(SEQUENCE, content, algorithm, encode(BIT_STRING, NO_UNUSED_BITS, signature)).toString("base64");
	const lines = text.match(PEM_LINE_PATTERN) ?? [];
	return ["-----BEGIN CERTIFICATE-----", ...lines, "-----END CERTIFICATE-----", ""].join("\n");
}

/**
 * Encode a value in DER: its tag, its length and its content.
 * @param tag What it is
 * @param parts Its content
 * @return The bytes
 */
function encode(tag: number, ...parts: readonly Uint8Array[]): Buffer {
	const content = Buffer.concat(parts);
	if (content.length <= MAX_SHORT_LENGTH) return Buffer.concat([Buffer.from([tag, content.length]), content]);
	const hex = content.length.toString(16);
	const length = Buffer.from(hex.length % 2 === 0 ? hex : `0${hex}`, "hex");
	return Buffer.concat([Buffer.from([tag, LONG_LENGTH_FLAG + length.length]), length, content]);
}

/** Encode an object identifier that is given as DER has it. */
function encodeId(id: string): Buffer {
	return encode(OBJECT_ID, Buffer.from(id, "hex"));
}

/** Encode a name that is only a common name. */
function encodeName(name: string): Buffer {
	const attribute = encode(SEQUENCE, encodeId(COMMON_NAME), encode(UTF8_STRING, Buffer.from(name)));
	return encode(SEQUENCE, encode(SET, attribute));
}

/** Encode a time so many days from now, as YYMMDDhhmmssZ. */
function encodeTime(days: number): Buffer {
	const digits = new Date(Date.now() + days * DAY_MS).toISOString().replace(/\D/g, "");
	return encode(UTC_TIME, Buffer.from(`${digits.slice(2, 14)}Z`));
}

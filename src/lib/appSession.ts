import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** The length of a secret or code: 256 random bits can't be guessed. */
const SECRET_BYTES = 32;
/** The most start codes that wait to be used. Beyond it the oldest one stops working. */
const MAX_CODES = 10;
/** How long a start code can be used. A browser needs seconds; the rest is for a person who copies the address. */
export const START_CODE_MINUTES = 10;
const START_CODE_LIFETIME_MS = START_CODE_MINUTES * 60_000;

/** A code that nobody has used yet. */
type StartCode = { text: string; createdMs: number };

/**
 * AppSession holds the secret that every command needs, and the codes that a page gets it with. Both live only in memory.
 */
export class AppSession {
	private secret: string;
	/** Oldest first. */
	private codes: StartCode[];
	private getNow: () => number;

	/**
	 * Create a session with a new secret.
	 * @param getNow Gets the time in milliseconds, from any start. Tests replace it
	 */
	public constructor(getNow = () => performance.now()) {
		this.secret = makeSecret();
		this.codes = [];
		this.getNow = getNow;
	}

	/** Get the secret. Never log it or put it in an address. */
	public getSecret(): string {
		return this.secret;
	}

	/**
	 * Check a secret that came with a request.
	 * @param text What came
	 * @return True when it is the secret. The time this takes doesn't tell how much of it is right
	 */
	public isSecret(text: string): boolean {
		return isSameText(text, this.secret);
	}

	/** Make a code that gives the secret once, within `START_CODE_MINUTES`. */
	public createCode(): string {
		const text = makeSecret();
		this.codes = [...this.codes, { text, createdMs: this.getNow() }].slice(-MAX_CODES);
		return text;
	}

	/**
	 * Use a code. It never works again.
	 * @param text The code that came with a request
	 * @return The secret, or null when there is no such code, or it is too old
	 */
	public useCode(text: string): string | null {
		const now = this.getNow();
		const codes = this.codes.filter(({ createdMs }) => now - createdMs < START_CODE_LIFETIME_MS);
		this.codes = codes.filter((code) => !isSameText(text, code.text));
		return this.codes.length < codes.length ? this.secret : null;
	}
}

/** Make a random text that is safe in an address. */
function makeSecret(): string {
	return randomBytes(SECRET_BYTES).toString("base64url");
}

/** Compare two texts in a time that doesn't depend on them. Their hashes always have the same length. */
function isSameText(a: string, b: string): boolean {
	const [hashA, hashB] = [a, b].map((text) => createHash("sha256").update(text).digest());
	return timingSafeEqual(hashA, hashB);
}

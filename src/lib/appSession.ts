import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** The length of a secret or code: 256 random bits can't be guessed. */
const SECRET_BYTES = 32;
/** The most start codes that wait to be used. Beyond it the oldest one stops working. */
const MAX_CODES = 10;

/**
 * AppSession holds the secret that every command needs, and the codes that a page gets it with. Both live only in memory.
 */
export class AppSession {
	private secret: string;
	/** Oldest first. */
	private codes: string[];

	/** Create a session with a new secret. */
	public constructor() {
		this.secret = makeSecret();
		this.codes = [];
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

	/** Make a code that gives the secret once. */
	public createCode(): string {
		const code = makeSecret();
		this.codes = [...this.codes, code].slice(-MAX_CODES);
		return code;
	}

	/**
	 * Use a code. It never works again.
	 * @param text The code that came with a request
	 * @return The secret, or null when there is no such code
	 */
	public useCode(text: string): string | null {
		const left = this.codes.filter((code) => !isSameText(text, code));
		if (left.length === this.codes.length) return null;
		this.codes = left;
		return this.secret;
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

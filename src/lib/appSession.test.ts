import { describe, expect, it } from "vitest";

import { AppSession } from "./appSession";

/** Get a session's secret, in the only way there is. */
function getSecret(session: AppSession): string {
	return session.useCode(session.createCode()) ?? "";
}

describe("AppSession", () => {
	it("has a secret of its own, and knows it", () => {
		const session = new AppSession();
		const secret = getSecret(session);

		expect(secret).toMatch(/^[\w-]{43}$/);
		expect(session.isSecret(secret)).toBe(true);
		expect(getSecret(new AppSession())).not.toBe(secret);
	});

	it("refuses anything else, whatever its length", () => {
		const session = new AppSession();
		const secret = getSecret(session);
		for (const text of ["", secret.slice(1), `${secret}x`, secret.toLowerCase() + "0", "é"]) {
			expect(session.isSecret(text)).toBe(false);
		}
	});

	it("gives the secret for a code, once", () => {
		const session = new AppSession();
		const code = session.createCode();

		expect(session.isSecret(code)).toBe(false);
		expect(session.useCode("nothing")).toBeNull();
		expect(session.useCode("")).toBeNull();
		expect(session.useCode(code)).toBe(getSecret(session));
		expect(session.useCode(code)).toBeNull();
	});

	it("takes a code for ten minutes, however many others are made", () => {
		let now = 5;
		const session = new AppSession(() => now);
		const [first, second] = [session.createCode(), session.createCode()];

		now += 10 * 60_000 - 1;
		expect(session.useCode(first)).toBe(getSecret(session));
		const third = session.createCode();
		now += 1;
		expect(session.useCode(second)).toBeNull();
		expect(session.useCode(third)).toBe(getSecret(session));
	});

	it("keeps several codes, but not without end", () => {
		const session = new AppSession();
		const codes = Array.from({ length: 11 }, () => session.createCode());

		expect(session.useCode(codes[0])).toBeNull();
		expect(session.useCode(codes[5])).toBe(getSecret(session));
		expect(session.useCode(codes[1])).toBe(getSecret(session));
	});
});

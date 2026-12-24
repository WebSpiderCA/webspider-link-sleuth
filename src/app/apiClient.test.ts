import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiClient } from "./apiClient";

let stored: Map<string, string>;
const fetchMock = vi.fn<typeof fetch>();
const storage = {
	getItem: (name: string) => stored.get(name) ?? null,
	setItem: (name: string, value: string) => void stored.set(name, value),
	removeItem: (name: string) => void stored.delete(name),
};

beforeEach(() => {
	stored = new Map();
	vi.stubGlobal("fetch", fetchMock.mockReset());
});

afterEach(() => {
	vi.unstubAllGlobals();
});

/** Make what the server says when it refuses. */
function refuse(status: number, code: string, field?: string): Response {
	return Response.json({ error: { code, message: "No\n\u202e.", field } }, { status });
}

describe("ApiClient", () => {
	it("changes the start code for the secret once, and sends the secret from then on", async () => {
		const client = new ApiClient(storage, "code1");
		fetchMock.mockResolvedValueOnce(Response.json({ secret: "s3cret" }));
		await client.connect();
		await client.connect();
		fetchMock.mockResolvedValueOnce(Response.json({ jobs: [] }));

		expect(await client.read("/api/jobs")).toEqual({ jobs: [] });
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(fetchMock.mock.calls[0]).toMatchObject(["/api/session", { method: "POST", body: '{"code":"code1"}' }]);
		expect(fetchMock.mock.calls[1][1]?.headers).toEqual({ Authorization: "Bearer s3cret" });
		expect([...stored.values()]).toEqual(["s3cret"]);
	});

	it("keeps the code when nothing answers, so that the next try can use it", async () => {
		const client = new ApiClient(storage, "code1");
		fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
		await expect(client.connect()).rejects.toMatchObject({ code: "no-answer" });
		fetchMock.mockResolvedValueOnce(Response.json({ secret: "s3cret" }));
		await client.connect();
		expect(stored.size).toBe(1);
	});

	it("goes on with the kept secret when the code was used already, and has no session without one", async () => {
		fetchMock.mockImplementation(() => Promise.resolve(refuse(403, "bad-code")));
		await expect(new ApiClient(storage, "old").connect()).rejects.toMatchObject({ code: "bad-code" });
		await expect(new ApiClient(storage, null).connect()).rejects.toMatchObject({ code: "no-session" });
		stored.set("webspider-secret", "s3cret");
		await new ApiClient(storage, "old").connect();
	});

	it("says what the server said, and which field is wrong", async () => {
		fetchMock.mockResolvedValueOnce(refuse(400, "bad-setting", "settings.depth"));
		const error = await new ApiClient(storage, null).send("/api/jobs", {}).catch((err: unknown) => err);
		expect(error).toMatchObject({ message: "No .", code: "bad-setting", field: "settings.depth" });
	});

	it("forgets the secret when the server doesn't know it", async () => {
		stored.set("webspider-secret", "old");
		fetchMock.mockResolvedValueOnce(refuse(401, "no-session"));
		await expect(new ApiClient(storage, null).read("/api/info")).rejects.toMatchObject({ code: "no-session" });
		expect(stored.size).toBe(0);
	});

	it("takes an answer that isn't the app's for none", async () => {
		fetchMock.mockResolvedValueOnce(new Response("<h1>Proxy</h1>", { status: 502 }));
		await expect(new ApiClient(storage, null).read("/api/info")).rejects.toMatchObject({ code: "no-answer" });
		fetchMock.mockResolvedValueOnce(new Response("<h1>Hello</h1>"));
		await expect(new ApiClient(storage, null).read("/api/info")).rejects.toMatchObject({ code: "no-answer" });
	});
});

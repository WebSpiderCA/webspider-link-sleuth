import type { FixtureSite } from "../fixtures/fixtureSite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { startFixtureSite } from "../fixtures/fixtureSite";

let site: FixtureSite;

beforeEach(async () => {
	site = await startFixtureSite();
});

afterEach(async () => {
	await site.close();
});

describe("FixtureSite", () => {
	it("serves a page, and 404 for what isn't there", async () => {
		site.add("/a.html", "<h1>A</h1>");
		const page = await fetch(site.getUrl("/a.html"));

		expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
		expect(await page.text()).toBe("<h1>A</h1>");
		expect((await fetch(site.getUrl("/b.html"))).status).toBe(404);
	});

	it("listens only on this computer's own address", () => {
		expect(site.getListenAddress()).toBe("127.0.0.1");
		expect(new URL(site.getUrl("/")).hostname).toBe("127.0.0.1");
		expect(new URL(site.getOtherSiteUrl("/")).hostname).toBe("localhost");
	});

	it("matches a path with its query first", async () => {
		site.add("/a", "any");
		site.add("/a?x=1", "one");

		expect(await (await fetch(site.getUrl("/a?x=1"))).text()).toBe("one");
		expect(await (await fetch(site.getUrl("/a?x=2"))).text()).toBe("any");
	});

	it("redirects", async () => {
		site.add("/old", { redirectTo: "/new", status: 301 });
		const response = await fetch(site.getUrl("/old"), { redirect: "manual" });

		expect(response.status).toBe(301);
		expect(response.headers.get("location")).toBe("/new");
	});

	it("can refuse HEAD", async () => {
		site.add("/a", { body: "A", headStatus: 405 });

		expect((await fetch(site.getUrl("/a"), { method: "HEAD" })).status).toBe(405);
		expect((await fetch(site.getUrl("/a"))).status).toBe(200);
	});

	it("sends byte ranges", async () => {
		site.add("/film", { body: Buffer.from("0123456789"), type: "video/mp4", hasRanges: true });
		const getRange = async (range: string): Promise<[number, string]> => {
			const response = await fetch(site.getUrl("/film"), { headers: { range } });
			return [response.status, await response.text()];
		};

		expect(await getRange("bytes=2-4")).toEqual([206, "234"]);
		expect(await getRange("bytes=7-")).toEqual([206, "789"]);
		expect(await getRange("bytes=-2")).toEqual([206, "89"]);
		expect(await getRange("bytes=20-")).toEqual([200, "0123456789"]);
	});

	it("sends an older character set as it is", async () => {
		site.add("/old", { body: Buffer.from("Café", "latin1"), type: "text/html; charset=iso-8859-1" });
		const bytes = await (await fetch(site.getUrl("/old"))).arrayBuffer();

		expect(Buffer.from(bytes).toString("latin1")).toBe("Café");
	});

	it("waits before it answers", async () => {
		site.add("/slow", { body: "slow", delayMs: 100 });
		const startedAt = performance.now();
		await fetch(site.getUrl("/slow"));

		// A timer can end a little early.
		expect(performance.now() - startedAt).toBeGreaterThan(90);
	});

	it("drops the connection before or in the middle of an answer", async () => {
		site.add("/before", { drop: "before" });
		site.add("/middle", { body: "x".repeat(1000), drop: "middle" });

		await expect(fetch(site.getUrl("/before"))).rejects.toThrow();
		const response = await fetch(site.getUrl("/middle"));
		expect(response.status).toBe(200);
		await expect(response.text()).rejects.toThrow();
	});

	it("remembers what it was asked", async () => {
		site.add("/a", ({ method }) => `asked with ${method}`);
		await fetch(site.getUrl("/a"), { headers: { "x-test": "yes" } });

		expect(site.getRequests("/a")).toMatchObject([
			{ method: "GET", path: "/a", host: "127.0.0.1", headers: { "x-test": "yes" } },
		]);
		site.clearRequests();
		expect(site.getRequests()).toEqual([]);
	});

	it("closes while an answer is still on its way", async () => {
		site.add("/slow", { delayMs: 60_000 });
		const request = fetch(site.getUrl("/slow")).catch(() => "ended");
		while (site.getRequests("/slow").length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
		await site.close();

		await expect(request).resolves.toBe("ended");
	});
});

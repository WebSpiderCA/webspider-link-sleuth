import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getAddressCommand, getFolderCommand, openAddress, openFolder } from "./systemOpener";

/** Nothing is really opened. */
const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn }));

const ADDRESS = "http://127.0.0.1:5000/#start=a-b_c";

let folder: string;

beforeEach(async () => {
	folder = await mkdtemp(join(tmpdir(), "webspider-open-"));
	vi.stubEnv("SystemRoot", "C:\\Windows");
	spawn.mockReset();
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await rm(folder, { recursive: true, force: true });
});

/** Make the next program start, or fail to. */
function mockStart(event: "spawn" | "error"): void {
	spawn.mockImplementationOnce(() => {
		const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
		setImmediate(() => child.emit(event, Object.assign(new Error("no"), { code: "ENOENT" })));
		return child;
	});
}

describe("getFolderCommand", () => {
	it("shows a folder, and never runs it", () => {
		expect(getFolderCommand("C:\\out\\a, b", "win32")).toEqual({
			program: "C:\\Windows\\explorer.exe",
			args: ['"C:\\out\\a, b"'],
		});
		expect(getFolderCommand("/out/x.app", "darwin")).toEqual({ program: "open", args: ["-a", "Finder", "/out/x.app"] });
		expect(getFolderCommand("/out/a", "linux")).toEqual({ program: "xdg-open", args: ["/out/a"] });
	});
});

describe("getAddressCommand", () => {
	it("opens the user's own browser, without a shell", () => {
		expect(getAddressCommand(ADDRESS, "win32")).toEqual({
			program: "C:\\Windows\\System32\\rundll32.exe",
			args: ["url.dll,FileProtocolHandler", ADDRESS],
		});
		expect(getAddressCommand(ADDRESS, "darwin")).toEqual({ program: "open", args: [ADDRESS] });
		expect(getAddressCommand(ADDRESS, "linux")).toEqual({ program: "xdg-open", args: [ADDRESS] });
	});
});

describe("openFolder", () => {
	it("starts the file manager", async () => {
		mockStart("spawn");
		await openFolder(folder);
		expect(spawn).toHaveBeenCalledOnce();
	});

	it("starts nothing for a file in the folder's place, or when it is gone", async () => {
		await writeFile(join(folder, "program.exe"), "");
		await expect(openFolder(join(folder, "program.exe"))).rejects.toThrow("isn't there");
		await expect(openFolder(join(folder, "nothing"))).rejects.toThrow("isn't there");
		expect(spawn).not.toHaveBeenCalled();
	});
});

describe("openAddress", () => {
	it("says so when the computer has nothing to open it with", async () => {
		mockStart("error");
		await expect(openAddress(ADDRESS)).rejects.toThrow("can't open it: ENOENT");
	});
});

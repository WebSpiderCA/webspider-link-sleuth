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
	vi.restoreAllMocks();
	await rm(folder, { recursive: true, force: true });
});

/** Make the next program start, or fail to. With an exit code, it ends with that right away. */
function mockStart(event: "spawn" | "error", exitCode?: number): void {
	spawn.mockImplementationOnce(() => {
		const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
		setImmediate(() => {
			child.emit(event, Object.assign(new Error("no"), { code: "ENOENT" }));
			if (exitCode !== undefined) setImmediate(() => child.emit("exit", exitCode));
		});
		return child;
	});
}

/** Be on another system until the test ends. */
function mockPlatform(platform: NodeJS.Platform): void {
	vi.spyOn(process, "platform", "get").mockReturnValue(platform);
}

describe("getFolderCommand", () => {
	it("shows a folder, and never runs it", () => {
		expect(getFolderCommand("C:\\out\\a, b", "win32")).toEqual({
			program: "C:\\Windows\\explorer.exe",
			args: ['"C:\\out\\a, b"'],
			hasExitCode: false,
		});
		expect(getFolderCommand("/out/x.app", "darwin")).toMatchObject({
			program: "open",
			args: ["-a", "Finder", "/out/x.app"],
		});
		expect(getFolderCommand("/out/a", "linux")).toMatchObject({ program: "xdg-open", args: ["/out/a"] });
	});
});

describe("getAddressCommand", () => {
	it("opens the user's own browser, without a shell", () => {
		expect(getAddressCommand(ADDRESS, "win32")).toEqual({
			program: "C:\\Windows\\System32\\rundll32.exe",
			args: ["url.dll,FileProtocolHandler", ADDRESS],
			hasExitCode: false,
		});
		expect(getAddressCommand(ADDRESS, "darwin")).toMatchObject({ program: "open", args: [ADDRESS] });
		expect(getAddressCommand(ADDRESS, "linux")).toEqual({ program: "xdg-open", args: [ADDRESS], hasExitCode: true });
	});
});

describe("openFolder", () => {
	it("starts the file manager", async () => {
		mockStart("spawn", 0);
		await openFolder(folder);
		expect(spawn).toHaveBeenCalledOnce();
	});

	it("doesn't mind how Explorer ends: with 1, also when it worked", async () => {
		mockPlatform("win32");
		mockStart("spawn", 1);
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
		mockPlatform("linux");
		mockStart("spawn", 3);
		await expect(openAddress(ADDRESS)).rejects.toThrow("can't open it: xdg-open ended with 3.");
	});

	it("doesn't wait for a browser to be closed", async () => {
		mockPlatform("linux");
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		try {
			mockStart("spawn");
			const opening = openAddress(ADDRESS);
			await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
			await vi.advanceTimersByTimeAsync(3000);
			await opening;
		} finally {
			vi.useRealTimers();
		}
	});
});

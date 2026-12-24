import type { SpawnOptions } from "node:child_process";

import { spawn } from "node:child_process";
import { lstat } from "node:fs/promises";
import { win32 } from "node:path";

import { AppError } from "./httpReplies";
import { getErrorCode } from "./safeFile";

/** A program and what to give it. */
type OpenCommand = { program: string; args: string[] };

/** Where Windows is when it doesn't say so. */
const DEFAULT_WINDOWS_DIR = "C:\\Windows";

/**
 * Show a folder in the computer's file manager.
 * @param folder The full path of a job's folder. Never one from a request
 * @return A promise that resolves when the file manager is starting. It rejects when the folder is gone, or there is no
 * file manager
 */
export async function openFolder(folder: string): Promise<void> {
	// A program that has taken the folder's place would be started instead.
	const isFolder = await lstat(folder).then(
		(stats) => stats.isDirectory(),
		() => false,
	);
	if (!isFolder) throw new AppError("bad-folder", "This folder isn't there. It may have been moved or deleted since.");
	await startProgram(getFolderCommand(folder));
}

/**
 * Open an address in the user's own browser.
 * @param address One of the app's own addresses
 * @return A promise that resolves when the browser is starting. It rejects when the computer has no way to do that
 */
export async function openAddress(address: string): Promise<void> {
	await startProgram(getAddressCommand(address));
}

/**
 * Get what shows a folder.
 * @param folder The folder's full path
 * @param platform The system
 * @return The command
 */
export function getFolderCommand(folder: string, platform: NodeJS.Platform = process.platform): OpenCommand {
	// In quotes: Explorer takes a comma in a path for the end of it. A path on Windows has no quotes of its own.
	if (platform === "win32") return { program: getWindowsProgram("explorer.exe"), args: [`"${folder}"`] };
	// By name: "open" alone starts a folder that is called "something.app".
	if (platform === "darwin") return { program: "open", args: ["-a", "Finder", folder] };
	return { program: "xdg-open", args: [folder] };
}

/**
 * Get what opens an address in the browser the user has chosen for the computer.
 * @param address The address
 * @param platform The system
 * @return The command
 */
export function getAddressCommand(address: string, platform: NodeJS.Platform = process.platform): OpenCommand {
	// Not "cmd /c start": that reads "&" and "%" in the address as its own.
	if (platform === "win32") {
		return { program: getWindowsProgram("System32\\rundll32.exe"), args: ["url.dll,FileProtocolHandler", address] };
	}
	return { program: platform === "darwin" ? "open" : "xdg-open", args: [address] };
}

/** Get the full path of a program of Windows, so that another one of the same name can't come first. */
function getWindowsProgram(name: string): string {
	return win32.join(process.env.SystemRoot ?? DEFAULT_WINDOWS_DIR, name);
}

/**
 * Start a program that goes on by itself.
 * @param command The program
 * @return A promise that resolves when it has started, and rejects when it isn't there
 */
async function startProgram({ program, args }: OpenCommand): Promise<void> {
	const options: SpawnOptions = { detached: true, stdio: "ignore", windowsVerbatimArguments: true };
	const child = spawn(program, args, options);
	try {
		await new Promise<void>((resolve, reject) => {
			child.once("error", reject);
			child.once("spawn", resolve);
		});
	} catch (err) {
		throw new AppError("not-available", `This computer can't open it: ${getErrorCode(err) || "unknown error"}.`);
	}
	child.unref();
}

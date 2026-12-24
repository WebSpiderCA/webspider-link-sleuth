import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { APP_NAME } from "./appInfo";
import { escapeHtml } from "./escape";
import { openAddress } from "./systemOpener";

/** Only the user can read the file: it holds a start code. */
const PRIVATE_MODE = 0o600;

/**
 * StartPage opens the app in the user's own browser, without showing the start code to the computer's other users. On
 * Linux and macOS they can read the arguments of every program, and could then use the code before the browser does. So
 * the browser gets the address of a file that only the user can read, and that leads to the app. On Windows they can't
 * read them, and an HTML file may belong to an editor there, so the browser gets the start address itself.
 */
export class StartPage {
	private path: string;
	private open: (address: string) => Promise<void>;
	private platform: NodeJS.Platform;

	/**
	 * Create it. Nothing is written until `show`.
	 * @param dir The app's own folder, which must exist
	 * @param name A name that no other running app uses
	 * @param open Opens an address in the user's browser. Tests replace it
	 * @param platform The system
	 */
	public constructor(
		dir: string,
		name: string,
		open: (address: string) => Promise<void> = openAddress,
		platform: NodeJS.Platform = process.platform,
	) {
		this.path = join(dir, `${name}.html`);
		this.open = open;
		this.platform = platform;
	}

	/**
	 * Open the app.
	 * @param startAddress A new start address
	 * @return A promise that resolves when the browser is starting. It rejects when none can be started
	 */
	public async show(startAddress: string): Promise<void> {
		if (this.platform === "win32") {
			await this.open(startAddress);
			return;
		}
		// A new file each time: one that is there already would keep its own mode.
		await this.remove();
		await writeFile(this.path, renderStartPage(startAddress), { flag: "wx", mode: PRIVATE_MODE });
		await this.open(pathToFileURL(this.path).href);
	}

	/**
	 * Remove the file. Not right after `show`: the browser may not have read it yet.
	 * @return A promise that resolves when it is gone
	 */
	public async remove(): Promise<void> {
		await rm(this.path, { force: true });
	}
}

/**
 * Write a page that leads to an address at once.
 * @param address The address
 * @return The page's HTML
 */
function renderStartPage(address: string): string {
	const [name, target] = [APP_NAME, address].map(escapeHtml);
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<meta http-equiv="refresh" content="0; url=${target}">
<title>${name}</title>
</head>
<body>
<p><a href="${target}">Open ${name}</a></p>
</body>
</html>
`;
}

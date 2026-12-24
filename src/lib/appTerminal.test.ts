import type { RunningApp } from "./appServer";

import { EventEmitter } from "node:events";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { AppTerminal } from "./appTerminal";

const ADDRESS = "http://127.0.0.1:5000/#start=";

/** A keyboard that a test presses Enter on. */
class FakeInput extends EventEmitter {
	public isTTY: boolean;
	public pause = vi.fn();

	public constructor(isTTY: boolean) {
		super();
		this.isTTY = isTTY;
	}

	/** Press Enter, and let what it starts begin. */
	public async pressEnter(): Promise<void> {
		this.emit("data", Buffer.from("\n"));
		await Promise.resolve();
	}
}

let messages: string[];
let addresses: string[];
let openInBrowser: ReturnType<typeof vi.fn<() => Promise<void>>>;

beforeEach(() => {
	messages = [];
	addresses = [];
	openInBrowser = vi.fn(() => Promise.resolve());
});

/** Make a terminal, with an app whose addresses are numbered. */
function makeTerminal(input: FakeInput): AppTerminal {
	let count = 0;
	const app: Pick<RunningApp, "createStartAddress" | "openInBrowser"> = {
		createStartAddress: () => ADDRESS + ++count,
		openInBrowser,
	};
	const add = (text: string): void => void messages.push(text);
	const logger = { info: add, debug: add, warn: add, error: add };
	return new AppTerminal(app, {
		logger,
		printAddress: (address) => addresses.push(address),
		input: input as unknown as NodeJS.ReadStream,
	});
}

describe("AppTerminal", () => {
	it("opens the app without showing its address", async () => {
		await makeTerminal(new FakeInput(true)).start(true);

		expect(openInBrowser).toHaveBeenCalledOnce();
		expect(addresses).toEqual([]);
		expect(messages.join()).not.toContain("127.0.0.1");
		expect(messages.at(-1)).toContain("press Ctrl+C");
	});

	it("shows the address when the browser can't be opened, and says what it is", async () => {
		openInBrowser.mockRejectedValue(new Error("No browser."));
		await makeTerminal(new FakeInput(false)).start(true);

		expect(addresses).toEqual([`${ADDRESS}1`]);
		expect(messages).toContain("WARN: Your browser can't be opened: No browser.");
		expect(messages.join()).toContain("It works once, within 10 minutes. Don't share it");
		// The address isn't in a message: those can end up in a log.
		expect(messages.join()).not.toContain("#start");
	});

	it("only shows the address when asked to", async () => {
		await makeTerminal(new FakeInput(false)).start(false);

		expect(openInBrowser).not.toHaveBeenCalled();
		expect(addresses).toEqual([`${ADDRESS}1`]);
		expect(messages.join()).not.toContain("press Enter");
	});

	it("opens the app again on Enter, one at a time, until it is stopped", async () => {
		const input = new FakeInput(true);
		const terminal = makeTerminal(input);
		await terminal.start(false);
		let finish = (): void => {};
		openInBrowser.mockImplementation(() => new Promise((resolve) => (finish = resolve)));

		await input.pressEnter();
		await input.pressEnter();
		expect(openInBrowser).toHaveBeenCalledTimes(1);
		finish();
		await vi.waitFor(async () => {
			await input.pressEnter();
			expect(openInBrowser).toHaveBeenCalledTimes(2);
		});
		finish();
		// A terminal that is closed isn't an error of the app's.
		input.emit("error", new Error("EIO"));

		terminal.stop();
		await input.pressEnter();
		expect(openInBrowser).toHaveBeenCalledTimes(2);
		expect(input.pause).toHaveBeenCalledOnce();
	});
});

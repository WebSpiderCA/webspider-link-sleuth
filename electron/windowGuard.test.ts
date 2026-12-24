import { beforeEach, describe, expect, it, vi } from "vitest";

import { guardContents, guardSession } from "./windowGuard";

const APP = "http://127.0.0.1:50123";
const OUTSIDE = "https://example.com/page";

type Listener = (event: { url: string; isMainFrame: boolean; preventDefault: () => void }) => void;
type OpenHandler = (details: { url: string }) => { action: string };

let listeners: Map<string, Listener>;
let openWindow: OpenHandler;
let openOutside: ReturnType<typeof vi.fn<(address: string) => void>>;

beforeEach(() => {
	listeners = new Map();
	openOutside = vi.fn();
	const contents = {
		on: (name: string, listener: Listener) => listeners.set(name, listener),
		setWindowOpenHandler: (handler: OpenHandler) => (openWindow = handler),
	};
	guardContents(contents as unknown as Parameters<typeof guardContents>[0], { appAddress: APP, openOutside });
});

/** Try something that Electron asks about first. True when it is let through. */
function isAllowed(name: string, url: string, isMainFrame = true): boolean {
	const preventDefault = vi.fn();
	listeners.get(name)?.({ url, isMainFrame, preventDefault });
	return !preventDefault.mock.calls.length;
}

describe("guardContents", () => {
	it.each([`${APP}/`, APP, `${APP}/#job=5f0c`, `${APP}/#start=code`])("lets the page go to itself: %s", (url) => {
		expect(isAllowed("will-frame-navigate", url)).toBe(true);
		expect(isAllowed("will-redirect", url)).toBe(true);
		expect(openOutside).not.toHaveBeenCalled();
	});

	it.each([
		OUTSIDE,
		`${APP}/app.js`,
		`${APP}/api/jobs`,
		`${APP}/?x`,
		`${APP}.example.com/`,
		"http://127.0.0.1:50124/",
		"http://localhost:50123/",
		"https://127.0.0.1:50123/",
		"http://name@127.0.0.1:50123/",
		"http://:password@127.0.0.1:50123/",
		"http://name:password@127.0.0.1:50123/#start=code",
		"http://127.0.0.1:50123@example.com/",
		"file:///C:/Windows/System32/calc.exe",
		"data:text/html,hello",
		"about:blank",
		"javascript:alert(1)",
		"not an address",
		"",
	])("refuses every other address: %s", (url) => {
		expect(isAllowed("will-frame-navigate", url)).toBe(false);
		expect(isAllowed("will-frame-navigate", url, false)).toBe(false);
		expect(isAllowed("will-redirect", url)).toBe(false);
	});

	it.each([
		[OUTSIDE, OUTSIDE],
		["http://x1.localhost:50124/report.html", "http://x1.localhost:50124/report.html"],
		["https://name:password@example.com/page", OUTSIDE],
		["mailto:someone@example.com", "mailto:someone@example.com"],
	])("opens a link in the user's own program, never in a window: %s", (url, opened) => {
		expect(openWindow({ url })).toEqual({ action: "deny" });
		expect(openOutside.mock.calls).toEqual([[opened]]);
	});

	it.each([
		"file:///C:/Windows/System32/calc.exe",
		"ms-settings:privacy",
		"search-ms:query=x",
		"smb://server/share",
		"\\\\server\\share\\program.exe",
		"javascript:alert(1)",
		"data:text/html,hello",
		"about:blank",
		"",
		// These could hold a start code.
		`${APP}/#start=code`,
		`${APP}/`,
		"http://name@127.0.0.1:50123/#start=code",
		"http://:password@127.0.0.1:50123/#start=code",
	])("opens nothing at all for %s", (url) => {
		expect(openWindow({ url })).toEqual({ action: "deny" });
		isAllowed("will-frame-navigate", url);
		expect(openOutside).not.toHaveBeenCalled();
	});

	it("opens an ordinary link of the page outside too, but nothing for a frame or a redirect", () => {
		isAllowed("will-frame-navigate", OUTSIDE, false);
		isAllowed("will-redirect", OUTSIDE);
		expect(openOutside).not.toHaveBeenCalled();
		isAllowed("will-frame-navigate", OUTSIDE);
		expect(openOutside.mock.calls).toEqual([[OUTSIDE]]);
	});

	it("refuses a page within the page", () => {
		expect(isAllowed("will-attach-webview", "")).toBe(false);
	});
});

describe("guardSession", () => {
	it("refuses every permission, device and download", () => {
		const session = {
			setPermissionRequestHandler: vi.fn(),
			setPermissionCheckHandler: vi.fn(),
			setDevicePermissionHandler: vi.fn(),
			on: vi.fn(),
		};
		guardSession(session as unknown as Parameters<typeof guardSession>[0]);

		const answer = vi.fn();
		session.setPermissionRequestHandler.mock.calls[0][0](null, "media", answer);
		expect(answer.mock.calls).toEqual([[false]]);
		expect(session.setPermissionCheckHandler.mock.calls[0][0](null, "geolocation")).toBe(false);
		expect(session.setDevicePermissionHandler.mock.calls[0][0]({ deviceType: "usb" })).toBe(false);
		const [name, listener] = session.on.mock.calls[0] as [string, Listener];
		const preventDefault = vi.fn();
		listener({ url: OUTSIDE, isMainFrame: true, preventDefault });
		expect([name, preventDefault.mock.calls.length]).toEqual(["will-download", 1]);
	});
});

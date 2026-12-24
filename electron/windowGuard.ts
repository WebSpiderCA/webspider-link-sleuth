import type { Session, WebContents } from "electron";

import { getSafeHref, parseHttpUrl } from "../src/lib/url";

/** Where the page may go, and what happens to the other addresses. */
type GuardOptions = {
	/** The app's own address, such as "http://127.0.0.1:50123". */
	appAddress: string;
	/** Opens an address in the user's own browser or mail program. It handles its own failures. */
	openOutside: (address: string) => void;
};

/** What of a session the guard sets. Tests replace it. */
type GuardedSession = Pick<
	Session,
	"setPermissionRequestHandler" | "setPermissionCheckHandler" | "setDevicePermissionHandler" | "on"
>;

/**
 * Keep a page where it belongs: it shows the app's own page and nothing else, and opens no windows. Links to elsewhere open
 * in the user's own browser.
 * @param contents What shows the page
 * @param options Where it may go
 */
export function guardContents(
	contents: Pick<WebContents, "on" | "setWindowOpenHandler">,
	{ appAddress, openOutside }: GuardOptions,
): void {
	const open = (address: string): void => {
		const outside = findOutsideAddress(address, appAddress);
		if (outside !== null) openOutside(outside);
	};
	contents.setWindowOpenHandler(({ url }) => {
		open(url);
		return { action: "deny" };
	});
	contents.on("will-frame-navigate", (event) => {
		if (isAppPage(event.url, appAddress)) return;
		event.preventDefault();
		// Only the page itself has links that a user can click.
		if (event.isMainFrame) open(event.url);
	});
	// The app's server never sends a page on.
	contents.on("will-redirect", (event) => {
		if (!isAppPage(event.url, appAddress)) event.preventDefault();
	});
	contents.on("will-attach-webview", (event) => event.preventDefault());
}

/**
 * Refuse what a page can ask the user or the computer for: the camera, the location, notifications, devices, downloads.
 * The app's page needs none of it.
 * @param session The page's session
 */
export function guardSession(session: GuardedSession): void {
	session.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
	session.setPermissionCheckHandler(() => false);
	session.setDevicePermissionHandler(() => false);
	session.on("will-download", (event) => event.preventDefault());
}

/**
 * Check whether an address is the app's own page.
 * @param address The address
 * @param appAddress The app's address
 * @return True for the page, wherever in it. False for everything else, the app's other files included
 */
function isAppPage(address: string, appAddress: string): boolean {
	const url = parseHttpUrl(address);
	if (url === null || url.username !== "" || url.password !== "") return false;
	return url.origin === appAddress && url.pathname === "/" && url.search === "";
}

/**
 * Find what to open outside the window.
 * @param address The address that the page wants to open
 * @param appAddress The app's address
 * @return The address without a login. Null when it isn't for a browser or mail program, or is the app's own, which may
 * hold a start code
 */
function findOutsideAddress(address: string, appAddress: string): string | null {
	const href = getSafeHref(address);
	return href === null || new URL(href).origin === appAddress ? null : href;
}

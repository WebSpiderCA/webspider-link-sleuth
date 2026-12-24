import type { ContextMenuParams, MenuItemConstructorOptions } from "electron";

/** What of a right click decides the menu. */
type ClickParams = Pick<ContextMenuParams, "isEditable" | "selectionText"> & {
	editFlags: Pick<ContextMenuParams["editFlags"], "canCut" | "canCopy" | "canPaste">;
};

/** More keys for what is in the menu already. Electron takes each key of a keyboard for one of its own. */
const EXTRA_KEYS: readonly MenuItemConstructorOptions[] = [
	// "+" is Shift and "=" on many keyboards, and people don't press Shift.
	{ role: "zoomIn", accelerator: "CmdOrCtrl+=" },
	{ role: "zoomIn", accelerator: "CmdOrCtrl+numadd" },
	{ role: "zoomOut", accelerator: "CmdOrCtrl+numsub" },
	{ role: "resetZoom", accelerator: "CmdOrCtrl+num0" },
	{ role: "reload", accelerator: "F5" },
];

/** What changes how the page is shown. The keys without an entry of their own are in it too, but not seen. */
const VIEW_MENU: MenuItemConstructorOptions = {
	label: "&View",
	submenu: [
		{ role: "reload" },
		{ type: "separator" },
		{ role: "resetZoom" },
		{ role: "zoomIn" },
		{ role: "zoomOut" },
		{ type: "separator" },
		{ role: "togglefullscreen" },
		...EXTRA_KEYS.map((item) => ({ ...item, visible: false, acceleratorWorksWhenHidden: true })),
	],
};

/**
 * Get the window's menu. Electron gives each item its usual name and keys on the system.
 * @param platform The system
 * @return The menu, for `Menu.buildFromTemplate`
 */
export function getMenuTemplate(platform: NodeJS.Platform): MenuItemConstructorOptions[] {
	if (platform === "darwin") return [{ role: "appMenu" }, { role: "editMenu" }, VIEW_MENU, { role: "windowMenu" }];
	return [
		// Its name is "Exit" on Windows, and "Quit" on Linux.
		{ label: "&File", submenu: [{ role: "quit" }] },
		{ role: "editMenu", label: "&Edit" },
		VIEW_MENU,
		{ label: "&Help", submenu: [{ role: "about" }] },
	];
}

/**
 * Get the menu for the right mouse button, which Electron doesn't have by itself.
 * @param params What was clicked
 * @return The menu. Empty when there is nothing to do there
 */
export function getClickMenu({ isEditable, selectionText, editFlags }: ClickParams): MenuItemConstructorOptions[] {
	if (isEditable) {
		return [
			{ role: "cut", enabled: editFlags.canCut },
			{ role: "copy", enabled: editFlags.canCopy },
			{ role: "paste", enabled: editFlags.canPaste },
			{ type: "separator" },
			{ role: "selectAll" },
		];
	}
	return selectionText.trim() ? [{ role: "copy" }] : [];
}

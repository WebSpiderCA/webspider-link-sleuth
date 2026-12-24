import type { MenuItemConstructorOptions } from "electron";

import { describe, expect, it } from "vitest";

import { getClickMenu, getMenuTemplate } from "./windowMenu";

const NOTHING = { canCut: false, canCopy: false, canPaste: false };

/** Get the items of a menu that is written out here. */
function getItems(menu: MenuItemConstructorOptions): MenuItemConstructorOptions[] {
	return Array.isArray(menu.submenu) ? menu.submenu : [];
}

describe("getMenuTemplate", () => {
	it.each(["win32", "linux"] as const)("has the usual menus on %s", (platform) => {
		const menus = getMenuTemplate(platform);
		expect(menus.map(({ label }) => label)).toEqual(["&File", "&Edit", "&View", "&Help"]);
		expect(getItems(menus[0])).toEqual([{ role: "quit" }]);
	});

	it("has the app's own menu first on macOS, and the one for windows", () => {
		const menus = getMenuTemplate("darwin");
		expect(menus.map(({ role, label }) => role ?? label)).toEqual(["appMenu", "editMenu", "&View", "windowMenu"]);
	});

	it.each(["win32", "linux", "darwin"] as const)("zooms with every key that people use for it on %s", (platform) => {
		const view = getMenuTemplate(platform).find(({ label }) => label === "&View")!;
		const hidden = getItems(view).filter(({ visible }) => visible === false);
		expect(hidden.map(({ role, accelerator }) => `${role} ${accelerator}`)).toEqual([
			"zoomIn CmdOrCtrl+=",
			"zoomIn CmdOrCtrl+numadd",
			"zoomOut CmdOrCtrl+numsub",
			"resetZoom CmdOrCtrl+num0",
			"reload F5",
		]);
		// macOS ignores the keys of hidden items without it.
		expect(hidden.every(({ acceleratorWorksWhenHidden }) => acceleratorWorksWhenHidden)).toBe(true);
	});

	it.each(["win32", "linux", "darwin"] as const)("has no developer tools on %s", (platform) => {
		expect(JSON.stringify(getMenuTemplate(platform))).not.toMatch(/devtools|viewMenu|forceReload/i);
	});
});

describe("getClickMenu", () => {
	it("cuts, copies and pastes in a field, as far as that is possible", () => {
		const menu = getClickMenu({ isEditable: true, selectionText: "", editFlags: { ...NOTHING, canPaste: true } });
		expect(menu.map(({ role, enabled }) => [role, enabled])).toEqual([
			["cut", false],
			["copy", false],
			["paste", true],
			[undefined, undefined],
			["selectAll", undefined],
		]);
	});

	it("copies text that is selected elsewhere, and is empty without any", () => {
		expect(getClickMenu({ isEditable: false, selectionText: "text", editFlags: NOTHING })).toEqual([{ role: "copy" }]);
		expect(getClickMenu({ isEditable: false, selectionText: " \n", editFlags: NOTHING })).toEqual([]);
	});
});

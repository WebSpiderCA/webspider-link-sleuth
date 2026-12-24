/** A page in the tree: where it is, and the number the report's data has for its address. */
type TreePage = { address: number; url: string; title: string };

/**
 * Show the site's pages by folder, as in a file manager. It runs inside the HTML report, so it can't use anything from
 * outside itself. A folder's content is made when it is opened, and in steps, so any number of pages is quick to show.
 * @param container Where to put the tree
 * @param pages The pages, in the order to show them
 * @param createLink Makes the link for an address, with its text
 */
export function showSiteTree(
	container: Element,
	pages: readonly TreePage[],
	createLink: (address: number, text: string) => Node,
): void {
	type Folder = {
		name: string;
		pages: { label: string; page: TreePage }[];
		folders: Map<string, Folder>;
		count: number;
	};

	/** The items added to a folder at a time. */
	const STEP = 100;

	/**
	 * Get a folder inside another, and make it when it is new.
	 * @param parent The folder it is in
	 * @param name Its name
	 * @return The folder
	 */
	const getFolder = (parent: Folder, name: string): Folder => {
		const known = parent.folders.get(name);
		if (known) return known;
		const folder: Folder = { name, pages: [], folders: new Map(), count: 0 };
		parent.folders.set(name, folder);
		return folder;
	};

	/**
	 * Sort the pages into folders. The first level is the sites, since a check can cover several.
	 * @return The folder that holds the sites
	 */
	const buildFolders = (): Folder => {
		const root: Folder = { name: "", pages: [], folders: new Map(), count: 0 };
		for (const page of pages) {
			const url = new URL(page.url);
			const names = url.pathname.split("/").slice(1);
			// What follows the last "/" is the page's own name. The query belongs to it: each one is another page.
			const label = (names.pop() ?? "") + url.search;
			let folder = getFolder(root, url.origin);
			folder.count++;
			for (const name of names) {
				folder = getFolder(folder, name);
				folder.count++;
			}
			folder.pages.push({ label: label || `${folder.name}/`, page });
		}
		return root;
	};

	/**
	 * Make the item for a page.
	 * @param label The text of its link
	 * @param page The page
	 * @return The item
	 */
	const createPageItem = (label: string, page: TreePage): HTMLElement => {
		const item = document.createElement("li");
		item.append(createLink(page.address, label));
		if (page.title) item.append(` ${page.title}`);
		return item;
	};

	/**
	 * Make the item for a folder. It is filled the first time it is opened.
	 * @param folder The folder
	 * @param isOpen Whether it starts open
	 * @return The item
	 */
	const createFolderItem = (folder: Folder, isOpen: boolean): HTMLElement => {
		const item = document.createElement("li");
		const details = document.createElement("details");
		const summary = document.createElement("summary");
		const count = document.createElement("span");
		const list = document.createElement("ul");
		count.className = "count";
		count.textContent = folder.count.toLocaleString("en");
		summary.append(`${folder.name}/ `, count);
		details.append(summary, list);
		details.addEventListener("toggle", () => {
			if (details.open && !list.hasChildNodes()) fillList(list, folder, false);
		});
		details.open = isOpen;
		item.append(details);
		return item;
	};

	/**
	 * Show a folder's content: its pages, then its folders.
	 * @param list The empty list to fill
	 * @param folder The folder
	 * @param isOpen Whether the folders in it start open
	 */
	const fillList = (list: Element, folder: Folder, isOpen: boolean): void => {
		const makers = [
			...folder.pages.map(
				({ label, page }) =>
					() =>
						createPageItem(label, page),
			),
			...[...folder.folders.values()].map((inner) => () => createFolderItem(inner, isOpen)),
		];
		let shownCount = 0;
		/** Add the next items, and a button for the rest when there are more. */
		const showMore = (): void => {
			const items = makers.slice(shownCount, shownCount + STEP).map((make) => make());
			shownCount += items.length;
			list.append(...items);
			if (shownCount >= makers.length) return;
			const item = document.createElement("li");
			const button = document.createElement("button");
			button.type = "button";
			button.textContent = `Show more (${(makers.length - shownCount).toLocaleString("en")} left)`;
			button.addEventListener("click", () => {
				item.remove();
				const lastItem = list.lastElementChild;
				showMore();
				// The button that had the focus is gone: go on from the first new item.
				lastItem?.nextElementSibling?.querySelector<HTMLElement>("a, summary")?.focus();
			});
			item.append(button);
			list.append(item);
		};
		showMore();
	};

	const root = buildFolders();
	const tree = document.createElement("ul");
	tree.className = "tree";
	fillList(tree, root, root.folders.size === 1);
	container.append(tree);
}

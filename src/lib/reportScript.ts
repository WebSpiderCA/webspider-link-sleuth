import type { CrawlState, ReportData, ReportListId, ReportRow, UrlKind, UrlStatus } from "../types/report";
import type { showSiteTree } from "./reportTree";

/**
 * Fill the lists of the HTML report. It runs inside the report, so it can't use anything from outside itself. Texts from
 * the crawled site are only ever added as text, never as HTML.
 * @param showTree Shows the site's pages by folder. It is given as an argument because it is another file's
 */
export function runReportScript(showTree: typeof showSiteTree): void {
	type Column<Row> = {
		label: string;
		/** What the column is sorted and searched by. */
		getValue: (row: Row) => string | number;
		/** What it shows, when that isn't the value. */
		show?: (row: Row) => Node | string;
	};

	/** The rows on the page at a time: more make every change slow. */
	const ROWS_SHOWN = 50;
	/** The places shown before the rest is folded away. */
	const PLACES_SHOWN = 3;
	/** The longest address shown. The link still leads to the whole one. */
	const MAX_SHOWN_LENGTH = 300;
	/** The first half of a character that a cut has split. */
	const SPLIT_CHARACTER_PATTERN = /[\ud800-\udbff]$/;

	/** What people read for each value of the report's fields. */
	const STATUS_LABELS: Record<UrlStatus, string> = {
		ok: "OK",
		redirect: "Redirect",
		broken: "Broken",
		blocked: "Blocked",
		skipped: "Skipped",
		unchecked: "Not checked",
	};
	const KIND_LABELS: Record<UrlKind, string> = { page: "Page", asset: "File", external: "Other site", mailto: "Mail" };
	const CRAWL_LABELS: Record<CrawlState, string> = {
		done: "Yes",
		partial: "In part",
		failed: "Couldn't be read",
		"past-depth": "Past --depth",
	};

	const data = JSON.parse(document.getElementById("report-data")?.textContent ?? "") as ReportData;
	const collator = new Intl.Collator("en", { numeric: true });

	/**
	 * Make an element.
	 * @param tag Its name
	 * @param className Its class, or ""
	 * @param content What is in it
	 * @return The element
	 */
	const create = <Tag extends keyof HTMLElementTagNameMap>(
		tag: Tag,
		className: string,
		...content: (Node | string)[]
	): HTMLElementTagNameMap[Tag] => {
		const element = document.createElement(tag);
		if (className) element.className = className;
		element.append(...content);
		return element;
	};

	/**
	 * Make a button.
	 * @param label Its text
	 * @param onClick What it does
	 * @return The button
	 */
	const createButton = (label: string, onClick: () => void): HTMLButtonElement => {
		const button = create("button", "", label);
		button.type = "button";
		button.addEventListener("click", onClick);
		return button;
	};

	/**
	 * Show an address, as a link when that is safe.
	 * @param index The address's number
	 * @param text The text to show, or the address itself when left out
	 * @return The link, or plain text for an address that mustn't be clickable
	 */
	const createLink = (index: number, text = data.addresses[index]): Node => {
		const shown =
			text.length > MAX_SHOWN_LENGTH
				? `${text.slice(0, MAX_SHOWN_LENGTH).replace(SPLIT_CHARACTER_PATTERN, "")}…`
				: text;
		const href = index in data.hrefs ? data.hrefs[index] : data.addresses[index];
		if (href === null) return create("span", "", shown);
		const link = create("a", "", shown);
		link.href = href;
		link.target = "_blank";
		link.rel = "noopener noreferrer";
		return link;
	};

	/**
	 * Show the places where an address was found: the first few, and the others behind a button.
	 * @param row The address's row
	 * @return The list, or "" when there are none
	 */
	const showPlaces = (row: ReportRow): Node | string => {
		const places = row.places ?? [];
		const items = places.map(([address, text]) =>
			create("li", "", createLink(address), text ? create("span", "muted", ` “${text}”`) : ""),
		);
		const missingCount = row.placeCount - places.length;
		if (missingCount > 0)
			items.push(
				create(
					"li",
					"muted",
					`and ${missingCount.toLocaleString("en")} more ${missingCount === 1 ? "place" : "places"}`,
				),
			);
		if (!items.length) return "";
		const cell = create("div", "", create("ul", "places", ...items.slice(0, PLACES_SHOWN)));
		if (items.length > PLACES_SHOWN) {
			const moreCount = row.placeCount - PLACES_SHOWN;
			const rest = create("ul", "places", ...items.slice(PLACES_SHOWN));
			cell.append(create("details", "", create("summary", "", `${moreCount.toLocaleString("en")} more`), rest));
		}
		return cell;
	};

	/**
	 * Show each step of a redirect.
	 * @param row The address's row
	 * @return The steps in order, each its status and address
	 */
	const showSteps = (row: ReportRow): Node =>
		create(
			"ol",
			"places",
			...(row.steps ?? []).map(([address, status]) => create("li", "", `${status ?? "?"} `, createLink(address))),
		);

	/**
	 * Show a list as a table with a search, sorting and buttons to go through it.
	 * @param id The list's id: its section is `list-<id>`
	 * @param rows Everything in the list
	 * @param columns The table's columns
	 * @param getStatus Gives a row's status, for a list that can be filtered by it
	 */
	const showList = <Row>(
		id: string,
		rows: readonly Row[],
		columns: readonly Column<Row>[],
		getStatus?: (row: Row) => UrlStatus,
	): void => {
		const container = document.querySelector(`#list-${id} .list`);
		if (!container || !rows.length) return;

		let searchTexts: Map<Row, string> | null = null;
		let sortColumn: Column<Row> | null = null;
		let isDescending = false;
		let firstRow = 0;
		let found = rows;

		const search = create("input", "");
		const status = create("select", "", new Option("Any status", ""));
		const counts = [create("span", "range"), create("span", "range")];
		const backButtons: HTMLButtonElement[] = [];
		const nextButtons: HTMLButtonElement[] = [];
		const body = create("tbody", "");
		const headings = columns.map((column) => {
			const heading = create(
				"th",
				"",
				createButton(column.label, () => sortBy(column)),
			);
			heading.scope = "col";
			return heading;
		});
		const table = create("table", "", create("thead", "", create("tr", "", ...headings)), body);

		/** Show the rows from `firstRow` on. */
		const showRows = (): void => {
			const shown = found.slice(firstRow, firstRow + ROWS_SHOWN);
			body.replaceChildren(
				...shown.map((row) =>
					create(
						"tr",
						"",
						...columns.map((column) => {
							const cell = create("td", "", column.show ? column.show(row) : String(column.getValue(row)));
							// On a phone, where a row is a card, the styles show this in front of the cell.
							cell.dataset.label = column.label;
							return cell;
						}),
					),
				),
			);
			const range = shown.length ? `${firstRow + 1}–${firstRow + shown.length}` : "0";
			const total = found.length.toLocaleString("en");
			for (const count of counts) count.textContent = `${range} of ${total}`;
			// A disabled button would lose the focus.
			for (const button of backButtons) button.ariaDisabled = String(firstRow === 0);
			for (const button of nextButtons) button.ariaDisabled = String(firstRow + ROWS_SHOWN >= found.length);
		};

		/** Find the rows that match the search and the status, sort them, and show the first ones. */
		const update = (): void => {
			const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
			if (words.length && !searchTexts) {
				searchTexts = new Map(
					rows.map((row) => [
						row,
						columns
							.map((column) => column.getValue(row))
							.join("\n")
							.toLowerCase(),
					]),
				);
			}
			found = rows.filter((row) => {
				if (status.value && getStatus?.(row) !== status.value) return false;
				const text = searchTexts?.get(row) ?? "";
				return words.every((word) => text.includes(word));
			});
			if (sortColumn) {
				const { getValue } = sortColumn;
				const direction = isDescending ? -1 : 1;
				const sorted = found.map((row) => ({ row, value: getValue(row) }));
				sorted.sort((a, b) => direction * compareValues(a.value, b.value));
				found = sorted.map(({ row }) => row);
			}
			firstRow = 0;
			showRows();
		};

		/**
		 * Sort by a column, or the other way round when it is already sorted by it.
		 * @param column The column
		 */
		const sortBy = (column: Column<Row>): void => {
			isDescending = sortColumn === column && !isDescending;
			sortColumn = column;
			for (const [i, heading] of headings.entries()) {
				heading.ariaSort = columns[i] === column ? (isDescending ? "descending" : "ascending") : null;
			}
			update();
		};

		/**
		 * Go to other rows.
		 * @param step How many rows further, or back when below 0
		 */
		const move = (step: number): void => {
			const next = firstRow + step;
			if (next < 0 || next >= found.length) return;
			firstRow = next;
			showRows();
			if (container.getBoundingClientRect().top < 0) container.scrollIntoView();
		};

		const pagers = counts.map((count) => {
			const back = createButton("Back", () => move(-ROWS_SHOWN));
			const next = createButton("Next", () => move(ROWS_SHOWN));
			backButtons.push(back);
			nextButtons.push(next);
			return create("div", "pager", back, count, next);
		});
		counts[0].role = "status";
		const tools = create("div", "tools");
		if (rows.length > ROWS_SHOWN || getStatus) {
			search.type = "search";
			search.addEventListener("input", update);
			tools.append(create("label", "", "Search ", search));
		}
		if (getStatus) {
			for (const [value, label] of Object.entries(STATUS_LABELS)) {
				const count = rows.filter((row) => getStatus(row) === value).length;
				if (count) status.append(new Option(`${label} (${count.toLocaleString("en")})`, value));
			}
			status.addEventListener("change", update);
			tools.append(create("label", "", "Status ", status));
		}
		if (rows.length > ROWS_SHOWN || getStatus) tools.append(pagers[0]);
		container.append(tools, table);
		if (rows.length > ROWS_SHOWN) container.append(pagers[1]);
		showRows();
	};

	/**
	 * Order two values: numbers by size, texts as in a dictionary.
	 * @param a One value
	 * @param b The other
	 * @return Below 0 when `a` comes first
	 */
	const compareValues = (a: string | number, b: string | number): number =>
		typeof a === "number" && typeof b === "number" ? a - b : collator.compare(String(a), String(b));

	const address: Column<ReportRow> = {
		label: "Address",
		getValue: (row) => data.addresses[row.address],
		show: (row) => createLink(row.address),
	};
	const status: Column<ReportRow> = {
		label: "Status",
		getValue: (row) => STATUS_LABELS[row.status],
		show: (row) => create("span", `badge ${row.status}`, STATUS_LABELS[row.status]),
	};
	const code: Column<ReportRow> = {
		label: "Code",
		getValue: (row) => row.code ?? 0,
		show: (row) => String(row.code ?? "–"),
	};
	const problem: Column<ReportRow> = { label: "Problem", getValue: (row) => row.problem ?? "" };
	const title: Column<ReportRow> = { label: "Title", getValue: (row) => row.title ?? "" };
	const places: Column<ReportRow> = {
		label: "Found on",
		getValue: (row) => (row.places ?? []).map(([from, text]) => `${data.addresses[from]} ${text}`).join("\n"),
		show: showPlaces,
	};

	const columnsByList: Record<ReportListId, Column<ReportRow>[]> = {
		broken: [address, code, problem, places],
		blocked: [address, code, problem, places],
		unread: [address, { label: "Problem", getValue: (row) => row.crawlError ?? "Unknown error" }, title],
		skipped: [address, status, { ...problem, label: "Reason" }, places],
		redirects: [
			address,
			{
				label: "Leads to",
				getValue: (row) => (row.final === undefined ? "" : data.addresses[row.final]),
				show: (row) => (row.final === undefined ? "–" : createLink(row.final)),
			},
			{
				label: "Steps",
				getValue: (row) => (row.steps ?? []).map(([, stepStatus]) => stepStatus).join(" "),
				show: showSteps,
			},
			places,
		],
		mailto: [
			address,
			status,
			{ label: "Mail servers or problem", getValue: (row) => row.problem ?? row.mx?.join(", ") ?? "" },
			places,
		],
		all: [
			address,
			status,
			code,
			{ label: "Kind", getValue: (row) => KIND_LABELS[row.kind] },
			{ label: "Type", getValue: (row) => row.type ?? "" },
			{ label: "Depth", getValue: (row) => row.depth ?? -1, show: (row) => String(row.depth ?? "–") },
			{ label: "Places", getValue: (row) => row.placeCount },
			{ label: "Links read", getValue: (row) => (row.crawl ? CRAWL_LABELS[row.crawl] : "–") },
			title,
		],
	};
	for (const [id, columns] of Object.entries(columnsByList) as [ReportListId, Column<ReportRow>[]][]) {
		const rows = data.lists[id].map((index) => data.rows[index]);
		showList(id, rows, columns, id === "all" ? (row) => row.status : undefined);
	}
	showList("anchors", data.anchors, [
		{ label: "Link", getValue: (row) => data.addresses[row.to], show: (row) => createLink(row.to) },
		{ label: "Missing part", getValue: (row) => `#${row.fragment}` },
		{ label: "Link text", getValue: (row) => row.text },
		{ label: "Found on", getValue: (row) => data.addresses[row.from], show: (row) => createLink(row.from) },
	]);
	showList("invalid", data.invalidLinks, [
		{ label: "Address as written", getValue: (row) => row.raw },
		{ label: "Link text", getValue: (row) => row.text },
		{ label: "Found on", getValue: (row) => data.addresses[row.from], show: (row) => createLink(row.from) },
	]);

	const treeContainer = document.querySelector("#list-pages .list");
	if (treeContainer && data.pages.length) {
		const pages = data.pages.map((index) => data.rows[index]);
		showTree(
			treeContainer,
			pages.map((row) => ({ address: row.address, url: data.addresses[row.address], title: row.title ?? "" })),
			createLink,
		);
	}
}

import type { AppState, Place } from "./appStore";

import { Announcer } from "./announcer";
import { ApiClient } from "./apiClient";
import { AppActions } from "./appActions";
import { AppStore } from "./appStore";
import { ConnectionView } from "./connectionView";
import { focusOn, setShown, setText } from "./dom";
import { EventFeed } from "./eventFeed";
import { JobList } from "./jobList";
import { JobPage } from "./jobPage";
import { getJobTitle, STATUS_TEXTS } from "./jobTexts";
import { StartView } from "./startView";

/** What follows the "#" when the app is opened: a code that works once. */
const START_CODE_PATTERN = /^#start=(.+)$/;

/** Find an element that index.html has. */
function getElement(id: string): HTMLElement {
	const element = document.getElementById(id);
	if (!element) throw new Error(`The page has no element "${id}".`);
	return element;
}

/** Take the start code out of the address, so that nobody can read or copy it there. */
function takeStartCode(): string | null {
	const code = START_CODE_PATTERN.exec(location.hash)?.[1];
	if (code === undefined) return null;
	history.replaceState(null, "", "/");
	return code;
}

/** Get what the browser's tab says. */
function getDocumentTitle({ place, jobs, info }: AppState): string {
	const name = info?.name ?? "WebSpider Link Sleuth";
	const job = place.kind === "job" ? jobs.find(({ id }) => id === place.id) : undefined;
	return job ? `${STATUS_TEXTS[job.status].label}: ${getJobTitle(job)} - ${name}` : name;
}

/** Make the parts of the page, connect them, and keep them up to date. */
async function runApp(): Promise<void> {
	const client = new ApiClient(sessionStorage, takeStartCode());
	const store = new AppStore();
	const actions = new AppActions(client, store, window);
	const feed = new EventFeed(client, {
		load: () => actions.load(),
		onEvent: (event) => actions.handleEvent(event),
		onConnection: (connection, connectionMessage) => {
			store.set({ connection, connectionMessage });
			if (connection === "connected") actions.loadMissing();
		},
	});

	const content = getElement("content");
	const side = getElement("side");
	const news = getElement("news");
	const connectionView = new ConnectionView(() => feed.retryNow());
	const jobList = new JobList();
	const announcer = new Announcer();
	getElement("connection").append(connectionView.getLine());
	getElement("no-session").append(connectionView.getNoSession());
	side.append(jobList.getElement());

	let place: Place | null = null;
	let view: StartView | JobPage | null = null;
	/** Show the page for another place. The keyboard goes with it, except at the start. */
	const showPlace = (next: Place): void => {
		if (view instanceof JobPage) view.close();
		view = next.kind === "job" ? new JobPage(actions, next.id) : new StartView(actions, next.basis);
		content.replaceChildren(view.getElement());
		if (place !== null) {
			window.scrollTo(0, 0);
			focusOn(view.getHeading());
		}
		place = next;
	};
	store.subscribe((state) => {
		if (state.place !== place) showPlace(state.place);
		const isUsable = state.connection !== "no-session";
		for (const element of [content, side, getElement("menu")]) setShown(element, isUsable);
		connectionView.update(state);
		jobList.update(state);
		view?.update(state);
		document.title = getDocumentTitle(state);
		if (state.info) setText(getElement("version"), `${state.info.name} ${state.info.version}`);
		const text = announcer.getNews(state, performance.now());
		if (text !== null) setText(news, text);
	});

	// Not by the address, which says what the page shows.
	for (const [link, target] of [
		["skip", content],
		["to-jobs", side],
	] as const) {
		getElement(link).addEventListener("click", (event) => {
			event.preventDefault();
			focusOn(target);
		});
	}
	getElement("new").addEventListener("click", () => actions.openStart());
	window.addEventListener("popstate", () => actions.openAddress());
	actions.openAddress();
	await feed.run();
}

runApp().catch((err: unknown) => {
	console.error(err);
	setText(getElement("content"), "This page doesn't work because of a mistake in it. Reload it to try again.");
});

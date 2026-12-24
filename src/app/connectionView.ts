import type { AppState } from "./appStore";

import { make, makeButton, setShown, setText } from "./dom";

const LOST_TEXT = "The app doesn't answer. What you see may be out of date. This page tries again by itself.";
const CLOSED_TEXT =
	"The app was closed. Reports and copies are in their folders. Start the app again to go on, and close this tab.";

/**
 * ConnectionView says when the page has lost its app.
 */
export class ConnectionView {
	private line: HTMLElement;
	private text: HTMLElement;
	private button: HTMLButtonElement;
	private noSession: HTMLElement;

	/**
	 * Create the view.
	 * @param retry Tries to connect now
	 */
	public constructor(retry: () => void) {
		this.text = make("p", {});
		this.button = makeButton("Try now", retry);
		this.line = make("div", { class: "notice warn connection", hidden: true }, this.text, this.button);
		this.noSession = make(
			"section",
			{ class: "panel no-session", hidden: true },
			make("h1", { tabindex: "-1" }, "Open the app again"),
			make(
				"p",
				{},
				"This page isn't connected to the app. That happens when the app was started again, or when its address is opened in another tab.",
			),
			make(
				"p",
				{},
				"Go back to where you started WebSpider Link Sleuth and open it from there. Your checks and copies are in its list.",
			),
		);
	}

	/** Get the line for the top of the page. It must be there from the start, so that a screen reader hears it change. */
	public getLine(): HTMLElement {
		return make("div", { role: "status" }, this.line);
	}

	/** Get what stands in for the whole page when it can't be used. */
	public getNoSession(): HTMLElement {
		return this.noSession;
	}

	/** Show how the page is connected. When it can't be used any more, the keyboard goes to where that is explained. */
	public update({ connection, connectionMessage }: AppState): void {
		const isLost = connection === "lost";
		setText(this.text, connection === "closed" ? CLOSED_TEXT : connectionMessage || LOST_TEXT);
		setShown(this.button, isLost);
		setShown(this.line, isLost || connection === "closed");
		const isNews = connection === "no-session" && this.noSession.hidden;
		setShown(this.noSession, connection === "no-session");
		if (isNews) this.noSession.querySelector("h1")?.focus();
	}
}

import type { AppInfo, JobMode, JobView } from "../types/app";
import type { AppActions } from "./appActions";
import type { AppState } from "./appStore";
import type { FieldProblem, FormValues } from "./formValues";

import { ApiError } from "./apiClient";
import { getMessage } from "./appActions";
import { cleanText, make, makeButton, setShown, setText } from "./dom";
import { getFormValues, needsSecrets, parseForm } from "./formValues";
import { getJobTitle } from "./jobTexts";
import { OutputInput } from "./outputInput";
import { FieldRow, SettingInputs, TYPING } from "./settingInputs";

/** What each kind of job is called in the form. */
const MODE_TEXTS: Readonly<Record<JobMode, { label: string; help: string; button: string }>> = {
	check: { label: "Check links", help: "Find links and pictures that don't work.", button: "Check the links" },
	mirror: { label: "Save a copy", help: "Keep the whole site, to read offline.", button: "Save a copy" },
};
const SETTINGS_PREFIX = "settings.";

/**
 * StartView is the form that starts a job.
 */
export class StartView {
	private actions: AppActions;
	private basis: JobView | null;
	private element: HTMLElement;
	private heading: HTMLElement;
	private addressRow: FieldRow;
	private moreAddressesRow: FieldRow;
	private frontSlot: HTMLElement;
	private moreSlot: HTMLElement;
	private more: HTMLDetailsElement;
	private outputLine: HTMLElement;
	private problem: HTMLElement;
	private browserNotice: HTMLElement;
	private button: HTMLButtonElement;
	private mode: JobMode;
	private info: AppInfo | null;
	private inputs: SettingInputs | null;
	private output: OutputInput | null;
	private isSending: boolean;
	/** Whether the app is there, and has a browser to work with. */
	private isReady: boolean;

	/**
	 * Create the form.
	 * @param actions Starts the job
	 * @param basis The job whose settings it starts with, or null
	 */
	public constructor(actions: AppActions, basis: JobView | null) {
		this.actions = actions;
		this.basis = basis;
		this.mode = basis?.mode ?? "check";
		this.info = null;
		this.inputs = null;
		this.output = null;
		this.isSending = false;
		this.isReady = false;
		this.heading = make("h1", {}, basis ? "Change the settings" : "Check a website, or save a copy of it");
		this.addressRow = new FieldRow(
			make("input", { ...TYPING, type: "text", inputmode: "url", placeholder: "example.com" }),
			"address",
			"Address of the website",
			"The page to start from. Links on the same site are followed from there.",
		);
		this.moreAddressesRow = new FieldRow(
			make("textarea", { ...TYPING, rows: "2" }),
			"more-addresses",
			"More start pages",
			"One address on each line, for pages that nothing links to.",
		);
		this.addressRow.setValue(basis?.startUrls[0] ?? "");
		this.moreAddressesRow.setValue(basis?.startUrls.slice(1).join("\n") ?? "");
		this.frontSlot = make("div", { class: "front" });
		this.moreSlot = make("div", { class: "groups" });
		this.more = make("details", { class: "more" }, make("summary", {}, "More settings"), this.moreSlot);
		this.outputLine = make("p", { class: "help path" });
		this.problem = make("p", { class: "notice bad", role: "alert", hidden: true });
		this.browserNotice = this.makeBrowserNotice();
		this.button = make("button", { type: "submit", class: "primary" });
		this.element = this.makeElement();
	}

	/** Get the form. */
	public getElement(): HTMLElement {
		return this.element;
	}

	/** Get the heading, where reading starts. */
	public getHeading(): HTMLElement {
		return this.heading;
	}

	/** Show what has changed: what the app is, and which browsers there are. */
	public update({ info, connection }: AppState): void {
		if (info !== null && info !== this.info) {
			this.info = info;
			this.showSettings(this.mode);
			setShown(this.browserNotice, info.browsers.length === 0);
		}
		this.isReady = connection === "connected" && Boolean(this.info?.browsers.length);
		this.setSending(this.isSending);
	}

	/** Put the form together. */
	private makeElement(): HTMLElement {
		const intro = this.basis
			? make("p", { class: "lead" }, `These are the settings of: ${cleanText(getJobTitle(this.basis))}.`)
			: make(
					"p",
					{ class: "lead" },
					"It opens every page in your browser, as a visitor would, and shows what doesn't work.",
				);
		const modes = Object.entries(MODE_TEXTS).map(([mode, { label, help }]) => this.makeModeChoice(mode, label, help));
		const form = make(
			"form",
			{ novalidate: true, class: "panel" },
			make("fieldset", { class: "modes" }, make("legend", {}, "What do you want to do?"), ...modes),
			this.addressRow.getElement(),
			this.makeSecretNotice(),
			this.frontSlot,
			this.browserNotice,
			this.problem,
			make("div", { class: "actions" }, this.button, this.outputLine),
			this.more,
		);
		form.addEventListener("submit", (event) => {
			event.preventDefault();
			void this.submit();
		});
		return make("div", {}, this.heading, intro, form);
	}

	/** Make the choice of one kind of job. */
	private makeModeChoice(mode: string, label: string, help: string): HTMLElement {
		const id = `mode-${mode}`;
		const radio = make("input", { type: "radio", name: "mode", id, value: mode, "aria-describedby": `${id}-help` });
		radio.checked = mode === this.mode;
		radio.addEventListener("change", () => this.showSettings(mode as JobMode));
		return make(
			"div",
			{ class: "mode" },
			radio,
			make("div", {}, make("label", { for: id }, label), make("p", { class: "help", id: `${id}-help` }, help)),
		);
	}

	/** Say which settings of the earlier job have to be typed again, or null when there are none. */
	private makeSecretNotice(): HTMLElement | null {
		if (!this.basis || !needsSecrets(this.basis)) return null;
		const { hasLogin, hasUserAgent, headerNames, cookieNames } = this.basis.secretSettings;
		const missing = [
			hasLogin ? "The user name and password in the address, as in https://name:password@example.com/." : null,
			headerNames.length ? `Headers: ${headerNames.join(", ")}.` : null,
			cookieNames.length ? `Cookies: ${cookieNames.join(", ")}.` : null,
			hasUserAgent ? "The browser name to send." : null,
		].filter((text) => text !== null);
		return make(
			"div",
			{ class: "notice warn" },
			make("p", {}, "Passwords and other secrets aren't kept. Type these again, where they are needed:"),
			make("ul", {}, ...missing.map((text) => make("li", {}, cleanText(text)))),
		);
	}

	/** Say that there is no browser. */
	private makeBrowserNotice(): HTMLElement {
		const check = (): void => {
			this.actions.loadInfo().catch((err: unknown) => this.showProblem(getMessage(err)));
		};
		return make(
			"div",
			{ class: "notice warn", role: "status", hidden: true },
			make("p", {}, make("strong", {}, "No browser was found on this computer.")),
			make(
				"p",
				{},
				"This app opens websites with Google Chrome, Microsoft Edge or Chromium. Install one of them first.",
			),
			makeButton("Look again", check),
		);
	}

	/**
	 * Show the settings of a kind of job. What was changed already stays.
	 * @param mode The kind
	 */
	private showSettings(mode: JobMode): void {
		const { info, mode: earlierMode } = this;
		const edited = info ? this.getEditedValues(info) : {};
		// Also before the app has said what it is: the choice is on the page already.
		this.mode = mode;
		if (!info) return;
		this.inputs = new SettingInputs(mode, { ...this.getFirstValues(mode, info), ...edited }, info.browsers);
		// It stays when only the browsers were looked for again.
		if (mode !== earlierMode || !this.output) {
			this.output = new OutputInput({
				mode,
				info,
				basis: this.basis,
				pickPlace: () => this.actions.pickPlace(),
				// It is called while the input is being made too.
				onChange: () => setText(this.outputLine, this.output?.describe() ?? ""),
			});
		}
		this.frontSlot.replaceChildren(...this.inputs.getFront());
		const [scope, ...others] = this.inputs.getGroups();
		scope.append(this.moreAddressesRow.getElement());
		this.moreSlot.replaceChildren(this.output.getElement(), scope, ...others);
		setText(this.outputLine, this.output.describe());
		setText(this.button, MODE_TEXTS[mode].button);
		this.clearProblems();
	}

	/** Get what the fields show before anybody changes them. */
	private getFirstValues(mode: JobMode, info: AppInfo): FormValues {
		const defaults = getFormValues(mode, info.defaults[mode]);
		if (!this.basis) return defaults;
		const { settings, secretSettings } = this.basis;
		return { ...defaults, ...getFormValues(this.basis.mode, settings, secretSettings) };
	}

	/** Get the fields that were changed since the form was made. */
	private getEditedValues(info: AppInfo): FormValues {
		const first = this.getFirstValues(this.mode, info);
		const values = Object.entries(this.inputs?.getValues() ?? {});
		return Object.fromEntries(values.filter(([name, value]) => value !== first[name]));
	}

	/** Check the form and send it. */
	private async submit(): Promise<void> {
		if (!this.info || !this.inputs || this.button.disabled) return;
		this.clearProblems();
		const addresses = [this.addressRow.getValue(), this.moreAddressesRow.getValue()].join("\n");
		const result = parseForm(this.mode, addresses, this.inputs.getValues(), this.info, this.output?.getOutput());
		if (!result.valid) {
			this.showFieldProblems(result.problems);
			return;
		}
		this.setSending(true);
		try {
			await this.actions.startJob(result.request);
		} catch (err) {
			const field = err instanceof ApiError ? err.getField() : null;
			const name = field?.startsWith(SETTINGS_PREFIX) ? field.slice(SETTINGS_PREFIX.length) : field;
			this.showFieldProblems([{ field: name ?? "", message: getMessage(err) }]);
		} finally {
			this.setSending(false);
		}
	}

	/** Show whether a request is on its way, and let the button be pressed only when one can be sent. */
	private setSending(isSending: boolean): void {
		this.isSending = isSending;
		this.button.disabled = isSending || !this.isReady;
	}

	/** Show what is wrong at each field, and go to the first one. */
	private showFieldProblems(problems: readonly FieldProblem[]): void {
		let first: HTMLElement | null = null;
		for (const { field, message } of problems) {
			const control = this.showFieldProblem(field, message);
			first ??= control;
		}
		if (!first) return;
		if (this.more.contains(first)) this.more.open = true;
		first.focus();
	}

	/** Show what is wrong with one field. It gives the control to correct, or null when the message is about no field. */
	private showFieldProblem(field: string, message: string): HTMLElement | null {
		if (field.startsWith("output") && this.output) {
			this.output.setProblem(message);
			return this.output.getControl();
		}
		const addressRows = new Map([
			["startUrls", this.addressRow],
			["moreStartUrls", this.moreAddressesRow],
		]);
		const row = addressRows.get(field) ?? this.inputs?.findRow(field);
		if (!row) {
			this.showProblem(message);
			return null;
		}
		row.setProblem(message);
		return row.getControl();
	}

	/** Show a message that belongs to no field. */
	private showProblem(message: string): void {
		setText(this.problem, message);
		setShown(this.problem, message !== "");
	}

	/** Forget what was wrong. */
	private clearProblems(): void {
		this.showProblem("");
		this.addressRow.setProblem("");
		this.moreAddressesRow.setProblem("");
		this.inputs?.clearProblems();
		this.output?.setProblem("");
	}
}

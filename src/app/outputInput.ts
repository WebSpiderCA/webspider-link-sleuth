import type { AppInfo, JobMode, JobView, OutputChoice, OutputPlace } from "../types/app";

import { getMessage } from "./appActions";
import { make, makeButton, setShown, setText } from "./dom";
import { FieldRow } from "./settingInputs";

const BASE_PLACE = "base";
type Choice = "new" | "job" | "picked";

/** What the input needs. */
type OutputParts = {
	mode: JobMode;
	info: Pick<AppInfo, "places" | "canPickFolder">;
	/** The earlier job that the form started from, or null. */
	basis: JobView | null;
	/** Shows the desktop app's folder picker. */
	pickPlace: () => Promise<OutputPlace | null>;
	/** Hears that something else was chosen. */
	onChange: () => void;
};

/**
 * OutputInput asks where the result goes: a new folder, that of the earlier job, or one the user picks.
 */
export class OutputInput {
	private parts: OutputParts;
	private element: HTMLElement;
	private radios: Map<Choice, HTMLInputElement>;
	private nameRow: FieldRow;
	private problem: HTMLElement;
	private pickedPath: HTMLElement;
	private picked: OutputPlace | null;

	public constructor(parts: OutputParts) {
		this.parts = parts;
		this.radios = new Map<Choice, HTMLInputElement>();
		this.picked = null;
		this.pickedPath = make("p", { class: "help path" });
		this.problem = make("p", { class: "field-problem", hidden: true });
		const input = make("input", { type: "text", autocomplete: "off", spellcheck: "false" });
		this.nameRow = new FieldRow(
			input,
			"output-name",
			"The folder's name",
			"Leave it empty for a name with the site and the time.",
		);
		input.addEventListener("input", parts.onChange);
		this.element = this.makeElement();
		this.select(this.canUpdate() && parts.mode === "mirror" ? "job" : "new");
	}

	public getElement(): HTMLElement {
		return this.element;
	}

	/** Get what a request says about it. Undefined is a new folder with an automatic name. */
	public getOutput(): OutputChoice | undefined {
		const { basis } = this.parts;
		const choice = this.getChoice();
		if (choice === "job" && basis) return { job: basis.id };
		if (choice === "picked" && this.picked) return { place: this.picked.id };
		const name = String(this.nameRow.getValue()).trim();
		return name ? { place: BASE_PLACE, name } : undefined;
	}

	/** Say in one sentence where the result goes. */
	public describe(): string {
		const { mode, info, basis } = this.parts;
		const what = mode === "check" ? "The report" : "The copy";
		const output = this.getOutput();
		if (output && "job" in output) {
			return `${mode === "check" ? "Replaces the report" : "Updates the copy"} in ${basis?.folder ?? ""}`;
		}
		if (output?.place === this.picked?.id && this.picked) return `${what} goes into ${this.picked.path}`;
		const base = info.places.find(({ id }) => id === BASE_PLACE)?.path ?? "";
		return `${what} goes into ${output?.name ? `the folder "${output.name}"` : "a new folder"} in ${base}`;
	}

	/** Say what is wrong with it, or "" when nothing is. */
	public setProblem(message: string): void {
		setText(this.problem, message);
		setShown(this.problem, message !== "");
	}

	/** Get the control to correct. */
	public getControl(): HTMLElement {
		return this.getChoice() === "new"
			? this.nameRow.getControl()
			: (this.radios.get(this.getChoice()) ?? this.nameRow.getControl());
	}

	/** Check whether there is an earlier folder to use again. */
	private canUpdate(): boolean {
		const { basis, mode } = this.parts;
		return basis !== null && basis.mode === mode && basis.hasResult;
	}

	/** Make the choices. */
	private makeElement(): HTMLElement {
		const { mode, info, basis } = this.parts;
		const newChoice = this.makeChoice("new", "A new folder", this.nameRow.getElement());
		const choices: HTMLElement[] = [];
		if (this.canUpdate()) {
			const label = mode === "check" ? "In place of the earlier report" : "Update the earlier copy";
			choices.push(this.makeChoice("job", label, make("p", { class: "help path" }, basis?.folder ?? "")));
		}
		if (info.canPickFolder) {
			const button = makeButton("Choose a folder…", () => void this.pick());
			choices.push(this.makeChoice("picked", "Another folder", make("div", {}, button, this.pickedPath)));
		}
		return make(
			"fieldset",
			{ class: "group" },
			make("legend", {}, "Where to save"),
			this.problem,
			// One choice alone is none.
			...(choices.length ? [newChoice, ...choices] : [this.nameRow.getElement()]),
		);
	}

	/** Make one choice, with what belongs to it. */
	private makeChoice(choice: Choice, label: string, extra: HTMLElement): HTMLElement {
		const id = `output-${choice}`;
		const radio = make("input", { type: "radio", name: "output", id, value: choice });
		radio.addEventListener("change", () => {
			this.select(choice);
			if (choice === "picked" && !this.picked) void this.pick();
		});
		this.radios.set(choice, radio);
		return make("div", { class: "field switch" }, radio, make("div", {}, make("label", { for: id }, label), extra));
	}

	/** Choose one, and show only what belongs to it. */
	private select(choice: Choice): void {
		for (const [name, radio] of this.radios) radio.checked = name === choice;
		setShown(this.nameRow.getElement(), choice === "new");
		this.setProblem("");
		this.parts.onChange();
	}

	private getChoice(): Choice {
		return [...this.radios].find(([, radio]) => radio.checked)?.[0] ?? "new";
	}

	/** Let the user pick a folder. */
	private async pick(): Promise<void> {
		try {
			const place = await this.parts.pickPlace();
			if (place) this.picked = place;
			setText(this.pickedPath, this.picked?.path ?? "");
			this.select(this.picked ? "picked" : "new");
		} catch (err) {
			this.setProblem(getMessage(err));
		}
	}
}

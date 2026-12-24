import type { AppInfo, JobMode } from "../types/app";
import type { FormValues } from "./formValues";
import type { SettingField } from "./settingFields";

import { make, setAttribute, setShown, setText } from "./dom";
import { FIELD_GROUPS, getFields } from "./settingFields";

/** The heights of fields with several lines. */
const TEXT_ROWS = "3";
/** For fields with addresses, names and numbers, which a browser would only get wrong. */
export const TYPING = { autocomplete: "off", spellcheck: "false", autocapitalize: "off" };

/** An element that holds a value. */
export type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
type GroupName = SettingField["group"];

/**
 * FieldRow is one control with its label, its line of help, and what is wrong with it.
 */
export class FieldRow {
	private element: HTMLElement;
	private control: Control;
	private problem: HTMLElement;

	/**
	 * Create a row.
	 * @param control The control. It gets an id and its description from this
	 * @param id Its id
	 * @param label Its label
	 * @param help What it is for
	 */
	public constructor(control: Control, id: string, label: string, help: string) {
		this.control = control;
		control.id = id;
		this.problem = make("p", { class: "field-problem", id: `${id}-problem`, hidden: true });
		const helpLine = make("p", { class: "help", id: `${id}-help` }, help);
		const labelElement = make("label", { for: id }, label);
		setAttribute(control, "aria-describedby", `${id}-problem ${id}-help`);
		const isSwitch = control instanceof HTMLInputElement && control.type === "checkbox";
		this.element = isSwitch
			? make("div", { class: "field switch" }, control, make("div", {}, labelElement, helpLine, this.problem))
			: make("div", { class: "field" }, labelElement, control, helpLine, this.problem);
	}

	/** Get the row. */
	public getElement(): HTMLElement {
		return this.element;
	}

	/** Get the control in it. */
	public getControl(): Control {
		return this.control;
	}

	/** Get what is typed or chosen. */
	public getValue(): string | boolean {
		return this.isSwitch() ? (this.control as HTMLInputElement).checked : this.control.value;
	}

	/** Fill it in. */
	public setValue(value: string | boolean): void {
		if (this.isSwitch()) (this.control as HTMLInputElement).checked = value === true;
		else this.control.value = String(value);
	}

	/** Say what is wrong with it, or "" when nothing is. */
	public setProblem(message: string): void {
		setText(this.problem, message);
		setShown(this.problem, message !== "");
		setAttribute(this.control, "aria-invalid", message ? "true" : null);
	}

	/** Check whether the control is a switch, whose value is on or off. */
	private isSwitch(): boolean {
		return this.control instanceof HTMLInputElement && this.control.type === "checkbox";
	}
}

/**
 * SettingInputs holds the controls for all settings of one kind of job.
 */
export class SettingInputs {
	private rows: Map<string, FieldRow>;
	private groups: Map<GroupName, HTMLElement[]>;

	/**
	 * Create the controls.
	 * @param mode The kind of job
	 * @param values What they show at first
	 * @param browsers The browsers to choose from
	 */
	public constructor(mode: JobMode, values: FormValues, browsers: AppInfo["browsers"]) {
		this.rows = new Map<string, FieldRow>();
		this.groups = new Map<GroupName, HTMLElement[]>();
		for (const field of getFields(mode)) {
			const row = new FieldRow(makeControl(field, browsers), `setting-${field.name}`, field.label, field.help);
			const value = values[field.name] ?? "";
			row.setValue(value);
			// The browser of an earlier job may be gone, and then the list has nothing chosen.
			if (field.kind === "browser" && row.getValue() !== value) row.setValue("auto");
			this.rows.set(field.name, row);
			this.groups.set(field.group, [...(this.groups.get(field.group) ?? []), row.getElement()]);
		}
	}

	/** Get the few controls that are always in sight. */
	public getFront(): HTMLElement[] {
		return this.groups.get("front") ?? [];
	}

	/** Get the others, each group with its heading. */
	public getGroups(): HTMLElement[] {
		return Object.entries(FIELD_GROUPS).flatMap(([name, title]) => {
			const rows = this.groups.get(name as GroupName);
			return rows ? [make("fieldset", { class: "group" }, make("legend", {}, title), ...rows)] : [];
		});
	}

	/** Get what is typed and chosen. */
	public getValues(): FormValues {
		return Object.fromEntries([...this.rows].map(([name, row]) => [name, row.getValue()]));
	}

	/** Get a setting's row, or null when there is no such setting here. */
	public findRow(name: string): FieldRow | null {
		return this.rows.get(name) ?? null;
	}

	/** Forget what was wrong. */
	public clearProblems(): void {
		for (const row of this.rows.values()) row.setProblem("");
	}
}

/** Make the control for a setting. */
function makeControl({ kind, placeholder }: SettingField, browsers: AppInfo["browsers"]): Control {
	if (kind === "switch") return make("input", { type: "checkbox" });
	if (kind === "browser") {
		const options = [{ id: "auto", name: "The first one found" }, ...browsers];
		return make("select", {}, ...options.map(({ id, name }) => make("option", { value: id }, name)));
	}
	if (kind === "lines" || kind === "headers" || kind === "cookies") {
		return make("textarea", { ...TYPING, rows: TEXT_ROWS });
	}
	// Not type="number": what isn't a number would then be read as nothing at all.
	const inputMode = kind === "number" ? "numeric" : kind === "seconds" ? "decimal" : "text";
	const className = kind === "text" ? null : "short";
	return make("input", {
		...TYPING,
		type: "text",
		inputmode: inputMode,
		class: className,
		placeholder: placeholder ?? null,
	});
}

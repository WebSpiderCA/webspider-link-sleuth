import type { AppInfo, JobView } from "../types/app";

import { getFormValues } from "./formValues";
import { getFields } from "./settingFields";

/**
 * Get the settings of a job that aren't as they are at first, for people to read.
 * @param job The job
 * @param info The first settings, and the browsers' names
 * @return Each setting's label and value. Of secret ones only the names
 */
export function getChangedSettings(
	job: JobView,
	{ defaults, browsers }: Pick<AppInfo, "defaults" | "browsers">,
): string[][] {
	const { mode, settings, secretSettings } = job;
	const usual = getFormValues(mode, defaults[mode]);
	const values = getFormValues(mode, settings);
	const rows = getFields(mode)
		.filter(({ name, isSecret }) => !isSecret && values[name] !== usual[name])
		.map(({ name, label, kind }) => {
			const value = values[name];
			if (typeof value === "boolean") return [label, value ? "Yes" : "No"];
			if (kind === "browser") return [label, browsers.find(({ id }) => id === value)?.name ?? value];
			return [label, value.replaceAll("\n", ", ") || "No limit"];
		});
	const { headerNames, cookieNames, hasUserAgent, hasLogin } = secretSettings;
	if (headerNames.length) rows.push(["Headers sent", headerNames.join(", ")]);
	if (cookieNames.length) rows.push(["Cookies sent", cookieNames.join(", ")]);
	if (hasUserAgent) rows.push(["Browser name to send", "Yes"]);
	if (hasLogin) rows.push(["User name and password", "Yes"]);
	return rows;
}

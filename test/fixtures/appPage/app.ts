import type { JobList, SessionReply } from "../../../src/types/app";

// A page for the server's own tests: it connects as the spec says, and shows how many jobs there are.

const SECRET_NAME = "webspider-secret";

/** Show a text to the user. */
function showStatus(text: string): void {
	const status = document.getElementById("status");
	if (status) status.textContent = text;
}

/** Get the session's secret with the code in the address, when there is one, and take the code out of there. */
async function startSession(): Promise<void> {
	const code = /^#start=(.+)$/.exec(location.hash)?.[1];
	if (!code) return;
	history.replaceState(null, "", "/");
	const reply = await fetch("/api/session", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ code }),
	});
	if (reply.ok) sessionStorage.setItem(SECRET_NAME, ((await reply.json()) as SessionReply).secret);
}

/** Connect to the app, and show what it says. */
async function connect(): Promise<void> {
	await startSession();
	const headers = { Authorization: `Bearer ${sessionStorage.getItem(SECRET_NAME) ?? ""}` };
	const reply = await fetch("/api/jobs", { headers });
	if (!reply.ok) {
		sessionStorage.removeItem(SECRET_NAME);
		showStatus("This page isn't connected. Open the app again from where you started it.");
		return;
	}
	const { jobs } = (await reply.json()) as JobList;
	showStatus(`The app is running. Jobs: ${jobs.length}.`);
}

connect().catch(() => showStatus("The app doesn't answer. Start it again."));

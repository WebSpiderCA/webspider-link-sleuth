import { setTimeout as startTimer } from "node:timers/promises";

/** The longest wait a Node timer can hold (a 32-bit signed integer). A longer one would end at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Wait for a time, or until the crawl is cancelled. Waits longer than a timer can hold end early, after 24.8 days.
 * @param ms Time to wait, in milliseconds
 * @param signal Cancels the wait
 * @return A promise that resolves when the time is up, and rejects with the signal's reason when cancelled
 */
export async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	try {
		await startTimer(Math.min(ms, MAX_TIMER_MS), undefined, { signal });
	} catch (err) {
		// The timer rejects with an error of its own, not with the reason the crawl was cancelled for.
		throw signal?.aborted ? signal.reason : err;
	}
}

/**
 * Wait for work that can't be cancelled itself, but stop waiting when the crawl is cancelled.
 * @param work The work to wait for. It may still finish after a cancel; its result is then dropped
 * @param signal Cancels the wait
 * @return A promise that settles as the work does, or rejects with the signal's reason when cancelled first
 */
export function waitOrCancel<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
	if (!signal) return work;
	return new Promise<T>((resolve, reject) => {
		const cancel = (): void => reject(signal.reason);
		if (signal.aborted) cancel();
		signal.addEventListener("abort", cancel, { once: true });
		void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
	});
}

/**
 * Wait for work that has no time limit of its own.
 * @param work The work to wait for. It may still finish later; its result is then dropped
 * @param ms The time limit, in milliseconds
 * @param error What to reject with when the time is up, or what that error says
 * @param signal Cancels the wait
 * @return A promise that settles as the work does, rejects with that error when the time is up first, and rejects with
 * the signal's reason when cancelled first
 */
export async function waitWithTimeout<T>(
	work: Promise<T>,
	ms: number,
	error: string | Error,
	signal?: AbortSignal,
): Promise<T> {
	const timer = new AbortController();
	const timeout = sleep(ms, timer.signal).then((): never => {
		throw typeof error === "string" ? new Error(error) : error;
	});
	try {
		return await waitOrCancel(Promise.race([work, timeout]), signal);
	} finally {
		timer.abort();
	}
}

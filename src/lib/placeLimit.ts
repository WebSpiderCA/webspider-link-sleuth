import { waitOrCancel } from "./cancel";

/**
 * PlaceLimit lets a limited number of tasks go on at once. The others wait, and get a place in the order they asked.
 */
export class PlaceLimit {
	private maxPlaces: number;
	private signal: AbortSignal | undefined;
	private takenCount: number;
	private waiters: Array<() => void>;

	/**
	 * Create a limit with every place free.
	 * @param maxPlaces Most places to have taken at once. Rounded down; anything below 1 counts as 1
	 * @param signal Cancels the crawl: tasks still waiting for a place then fail with its reason
	 */
	public constructor(maxPlaces: number, signal?: AbortSignal) {
		// Written this way round so that NaN becomes 1 too.
		this.maxPlaces = maxPlaces >= 1 ? Math.floor(maxPlaces) : 1;
		this.signal = signal;
		this.takenCount = 0;
		this.waiters = [];
	}

	/**
	 * Run a task once there is a place for it.
	 * @param task The work. It mustn't wait for another place of this limit
	 * @return A promise that settles as the task does, and rejects with the signal's reason when the crawl is cancelled
	 * before it started
	 */
	public async run<T>(task: () => Promise<T>): Promise<T> {
		await this.takePlace();
		try {
			return await task();
		} finally {
			this.givePlace();
		}
	}

	/**
	 * Wait until there is a free place, and take it.
	 * @return A promise that resolves when the task may start, and rejects with the signal's reason when the crawl is
	 * cancelled
	 */
	private async takePlace(): Promise<void> {
		this.signal?.throwIfAborted();
		if (this.takenCount < this.maxPlaces) {
			this.takenCount++;
			return;
		}
		let takeOver = (): void => {};
		const place = new Promise<void>((resolve) => {
			takeOver = resolve;
		});
		this.waiters.push(takeOver);
		try {
			await waitOrCancel(place, this.signal);
		} catch (err) {
			const index = this.waiters.indexOf(takeOver);
			if (index !== -1) this.waiters.splice(index, 1);
			// It was given the place just as the crawl was cancelled.
			else this.givePlace();
			throw err;
		}
	}

	/** Give a place to the task that has waited longest, or make it free. */
	private givePlace(): void {
		const takeOver = this.waiters.shift();
		if (takeOver) takeOver();
		else this.takenCount--;
	}
}

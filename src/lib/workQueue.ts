/** Work to do, and where its failure goes. */
type QueuedTask = {
	run: () => Promise<void>;
	onError: (error: unknown) => void;
};

/**
 * WorkQueue runs tasks in the order they were added, a limited number at a time. A running task may add more.
 */
export class WorkQueue {
	private limit: number;
	private signal: AbortSignal | undefined;
	private waiting: QueuedTask[];
	private runningCount: number;
	private idleWaiters: Array<() => void>;
	private handlerErrors: unknown[];

	/**
	 * Create an empty queue for one crawl.
	 * @param limit Most tasks to run at once (`--concurrency`). Rounded down; anything below 1 counts as 1
	 * @param signal Cancels the crawl: tasks that haven't started then fail with its reason
	 */
	public constructor(limit: number, signal?: AbortSignal) {
		// Written this way round so that NaN becomes 1 too: with it, no task would ever start.
		this.limit = limit >= 1 ? Math.floor(limit) : 1;
		this.signal = signal;
		this.waiting = [];
		this.runningCount = 0;
		this.idleWaiters = [];
		this.handlerErrors = [];
	}

	/**
	 * Add a task. It never starts before this call returns.
	 * @param run Does the work. After a cancel it must still settle: the queue waits for it
	 * @param onError Gets the error when the task fails, or the signal's reason when it was cancelled before it started
	 */
	public add(run: () => Promise<void>, onError: (error: unknown) => void): void {
		this.waiting.push({ run, onError });
		this.startTasks();
	}

	/**
	 * Wait until every task has ended and every failure has been handled, tasks added meanwhile included.
	 * @return A promise that resolves when nothing is left, and rejects when an `onError` itself threw
	 */
	public async waitUntilIdle(): Promise<void> {
		// Again after each one: a task may have been added between the last one's end and this going on.
		while (this.runningCount > 0) await new Promise<void>((resolve) => this.idleWaiters.push(resolve));
		if (this.handlerErrors.length > 0) throw this.handlerErrors[0];
	}

	/** Start waiting tasks while there is room. */
	private startTasks(): void {
		while (this.runningCount < this.limit) {
			const task = this.waiting.shift();
			if (!task) return;
			this.runningCount++;
			void this.runTask(task);
		}
	}

	/**
	 * Run one task to its end, then make room for the next.
	 * @param task The task
	 * @return A promise that resolves when the task has ended. It never rejects
	 */
	private async runTask(task: QueuedTask): Promise<void> {
		// Let the code that added the task finish first.
		await Promise.resolve();
		try {
			this.signal?.throwIfAborted();
			await task.run();
		} catch (error) {
			this.handleFailure(task, error);
		}
		this.runningCount--;
		this.startTasks();
		if (this.runningCount > 0) return;
		for (const resolve of this.idleWaiters.splice(0)) resolve();
	}

	/**
	 * Give a failure to the task's own handler. An error in the handler is kept for `waitUntilIdle`, so that it neither
	 * stops the queue nor gets lost.
	 * @param task The task that failed
	 * @param error What it failed with
	 */
	private handleFailure(task: QueuedTask, error: unknown): void {
		try {
			task.onError(error);
		} catch (handlerError) {
			this.handlerErrors.push(handlerError);
		}
	}
}

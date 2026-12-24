/**
 * What asks a program to end: Ctrl+C, a service manager, a terminal that is closed, and Ctrl+Break on Windows.
 */
const END_SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"];
/** npm passes Ctrl+C on to a program that got it from the terminal already. Nobody presses it twice this fast. */
const REPEAT_MS = 500;

/** What a run was cancelled with, so that it can be told from a failure. */
export class CancelledError extends Error {
	/** Create the error. */
	public constructor() {
		super("The run was cancelled.");
		this.name = "CancelledError";
	}
}

type CancelActions = {
	/** Tells the user that the run is stopping. */
	onCancel: () => void;
	/** Ends the program at once. */
	onStopNow: () => void;
};

/** What the signals come from. Tests replace it. */
type SignalSource = Pick<NodeJS.Process, "on">;

/**
 * CancelSignals turns the system's signals into the cancelling of a run: the first one lets it finish what it has, and a
 * second one ends the program.
 */
export class CancelSignals {
	private actions: CancelActions;
	private source: SignalSource;
	private controller: AbortController;
	private cancelledMs: number;
	private isFinished: boolean;

	/**
	 * Create it. Nothing changes until `listen`.
	 * @param actions What to do for each
	 * @param source What the signals come from
	 */
	public constructor(actions: CancelActions, source: SignalSource = process) {
		this.actions = actions;
		this.source = source;
		this.controller = new AbortController();
		this.cancelledMs = 0;
		this.isFinished = false;
	}

	/** Get what cancels the run. */
	public getSignal(): AbortSignal {
		return this.controller.signal;
	}

	/** Take over from the system, which would end the program at the first signal. */
	public listen(): void {
		for (const name of END_SIGNALS) this.source.on(name, () => this.handleSignal());
	}

	/**
	 * Say that the result is there. Signals do nothing from then on: if the system had them back, one that comes in the
	 * last moment would replace the exit code.
	 */
	public finish(): void {
		this.isFinished = true;
	}

	/** Cancel the run, or end the program when it is being cancelled already. */
	private handleSignal(): void {
		if (this.isFinished) return;
		if (!this.controller.signal.aborted) {
			this.cancelledMs = performance.now();
			this.actions.onCancel();
			this.controller.abort(new CancelledError());
		} else if (performance.now() - this.cancelledMs >= REPEAT_MS) {
			this.actions.onStopNow();
		}
	}
}

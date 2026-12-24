/** Writes what a run has to say. Each call is one line, without secrets. */
export type Logger = {
	/** What the user needs to see. */
	info: (message: string) => void;
	/** Details, shown only when the user asks for them. */
	debug: (message: string) => void;
	/** A problem the run can go on after. */
	warn: (message: string) => void;
	/** A failure. Always shown. */
	error: (message: string) => void;
};

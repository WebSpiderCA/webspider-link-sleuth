import type { CheckOptions } from "./crawl";
import type { MirrorOptions } from "./mirror";

/** The commands that crawl a site. */
export type CrawlCommand = "check" | "mirror";
/** What the program can do. */
export type CommandName = CrawlCommand | "gui";

/** An option of the command line. */
export type Flag = {
	/** Its name, without "--". */
	name: string;
	/** Its one-letter name, without "-". */
	short?: string;
	/** What follows it, as the help shows it, such as "<n>". Without it, the option is a switch. */
	value?: string;
	/** Whether it can be given more than once. Otherwise the last one counts. */
	isList?: boolean;
	/** The commands that have it. */
	commands: readonly CommandName[];
	/** The heading it is under in the help. */
	group: string;
	/** What the help says about it. */
	help: string;
	/** The setting it gives, as `CheckOptions` and `MirrorOptions` name it, when it is one of those. */
	option?: string;
	/** What a switch sets that setting to. */
	setsTo?: boolean;
};

/** The options that were given: their names without "--", with their values. A switch has none. */
export type FlagValues = ReadonlyMap<string, readonly string[]>;

/** What somebody asked for on the command line. */
export type CommandLine =
	| { kind: "help"; topic: CommandName | null }
	| { kind: "version" }
	| { kind: "run"; command: CommandName; flags: FlagValues; addresses: readonly string[] };

/** What a run writes to the terminal. */
export type OutputConfig = {
	/** Print only the summary, as JSON. */
	isJson: boolean;
	isQuiet: boolean;
	isVerbose: boolean;
};

/** Everything a check or a mirror needs to know, checked. */
export type CrawlConfig = { output: OutputConfig } & (
	{ command: "check"; options: CheckOptions; failOnBroken: boolean } | { command: "mirror"; options: MirrorOptions }
);

/** The same for the app. */
export type AppConfig = {
	command: "gui";
	/** The port of its server, or 0 for a free one. */
	port: number;
	/** Whether to open it in the user's browser. Otherwise its address is printed. */
	isOpened: boolean;
};

/** Everything a command needs to know. */
export type RunConfig = CrawlConfig | AppConfig;

/** How a run ended, for the terminal. */
export type RunSummary = {
	/** What a person reads, line by line. */
	lines: string[];
	/** What `--json` prints. */
	json: object;
	exitCode: number;
};

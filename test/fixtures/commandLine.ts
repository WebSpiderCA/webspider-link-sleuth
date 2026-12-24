import type { ChildProcess } from "node:child_process";

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { POWERSHELL_ARGS } from "./processes";

/** The built program. The tests' global setup builds it. */
export const PROGRAM_PATH = fileURLToPath(new URL("../../bin/webspider.js", import.meta.url));

/**
 * Runs a program in a console on Windows, and presses Ctrl+C in it for each character it reads. Node's `kill("SIGINT")` can't
 * do that: there, it ends a program at once, as `SIGKILL` does. A program that was started in the background ignores
 * Ctrl+C, and so does everything it starts, so that is turned off first. The script itself ignores it afterwards.
 */
const CONSOLE_SCRIPT = `
$kernel = Add-Type -Name Kernel -Namespace Test -PassThru -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(IntPtr handler, bool isIgnored);
[DllImport("kernel32.dll")] public static extern bool GenerateConsoleCtrlEvent(uint type, uint group);
'@
[void]$kernel::SetConsoleCtrlHandler([IntPtr]::Zero, $false)
$info = New-Object Diagnostics.ProcessStartInfo($env:TEST_PROGRAM, $env:TEST_ARGUMENTS)
$info.UseShellExecute = $false
$program = [Diagnostics.Process]::Start($info)
[void]$kernel::SetConsoleCtrlHandler([IntPtr]::Zero, $true)
$keys = [Console]::OpenStandardInput()
$key = New-Object byte[] 1
$reading = $keys.ReadAsync($key, 0, 1)
while (-not $program.WaitForExit(20)) {
	if ($reading.IsCompleted -and $reading.Result -eq 1) {
		[void]$kernel::GenerateConsoleCtrlEvent(0, 0)
		$reading = $keys.ReadAsync($key, 0, 1)
	}
}
[Environment]::Exit($program.ExitCode)
`;

/** How the program ended. */
export type ProgramResult = {
	/** Null when a signal ended it, which none of the tests wants. */
	exitCode: number | null;
	stdout: string;
	stderr: string;
};

/** A program that runs. */
type RunningProgram = {
	/** Resolves when it has ended and everything it wrote was read. */
	result: Promise<ProgramResult>;
	/** Wait until it has written a text to stderr. It rejects when the program ends without it. */
	waitForText: (text: string) => Promise<void>;
	/**
	 * Wait until it has written a whole line to stdout, and get that line. What it wrote to stderr later can arrive first: they
	 * are two pipes. It rejects when the program ends without one.
	 */
	waitForLine: () => Promise<string>;
};

/** A program that runs in a terminal. */
export type TerminalProgram = RunningProgram & {
	/** Press Ctrl+C in its terminal. */
	pressCtrlC: () => void;
};

/**
 * Run the built program to its end, as a user would, with its output in pipes.
 * @param args The command line
 * @param cwd The folder to start it in, where it also keeps its temporary files
 * @param env Variables it gets besides this program's own
 * @return A promise that resolves to how it ended
 */
export async function runProgram(
	args: readonly string[],
	cwd: string,
	env: Record<string, string> = {},
): Promise<ProgramResult> {
	const child = spawn(process.execPath, [PROGRAM_PATH, ...args], {
		cwd,
		env: { ...getEnv(cwd), ...env },
		windowsHide: true,
	});
	return watchProgram(child).result;
}

/**
 * Start the built program in a terminal of its own, so that Ctrl+C reaches it and not the tests.
 * @param args The command line. Nothing in it may have a quote
 * @param cwd The folder to start it in, where it also keeps its temporary files
 * @param env Variables it gets besides this program's own
 * @param programPath The program, when it isn't the one in `bin/`
 * @return The program
 */
export function startInTerminal(
	args: readonly string[],
	cwd: string,
	env: Record<string, string> = {},
	programPath = PROGRAM_PATH,
): TerminalProgram {
	const programArgs = [programPath, ...args];
	if (process.platform !== "win32") {
		const child = spawn(process.execPath, programArgs, { cwd, env: { ...getEnv(cwd), ...env } });
		return { ...watchProgram(child), pressCtrlC: () => void child.kill("SIGINT") };
	}
	const terminalEnv = {
		...getEnv(cwd),
		...env,
		TEST_PROGRAM: process.execPath,
		TEST_ARGUMENTS: programArgs.map((arg) => `"${arg}"`).join(" "),
	};
	const terminal = spawn("powershell.exe", [...POWERSHELL_ARGS, CONSOLE_SCRIPT], {
		cwd,
		env: terminalEnv,
		windowsHide: true,
	});
	return { ...watchProgram(terminal), pressCtrlC: () => void terminal.stdin.write("c") };
}

/** Get the environment for a program whose temporary files, a browser's profile among them, are in a folder. */
function getEnv(folder: string): NodeJS.ProcessEnv {
	return { ...process.env, TMPDIR: folder, TEMP: folder, TMP: folder };
}

/** Collect what a program writes. */
function watchProgram(child: ChildProcess): RunningProgram {
	let stdout = "";
	let stderr = "";
	child.stdout?.setEncoding("utf8").on("data", (text: string) => (stdout += text));
	child.stderr?.setEncoding("utf8").on("data", (text: string) => (stderr += text));
	const result = new Promise<ProgramResult>((resolve, reject) => {
		child.once("error", reject);
		child.once("close", (exitCode) => resolve({ exitCode, stdout, stderr }));
	});
	/** Look at what was written now, and each time more comes, until something is found. */
	const waitUntilFound = <T>(find: () => T | undefined, name: string): Promise<T> =>
		new Promise((resolve, reject) => {
			const look = (): void => {
				const found = find();
				if (found !== undefined) resolve(found);
			};
			for (const stream of [child.stdout, child.stderr]) stream?.on("data", look);
			child.once("close", () => reject(new Error(`It ended without writing ${name}: ${stdout}${stderr}`)));
			look();
		});
	return {
		result,
		waitForText: async (text) => {
			await waitUntilFound(() => stderr.includes(text) || undefined, `"${text}"`);
		},
		waitForLine: () => waitUntilFound(() => /^(.*?)\r?\n/.exec(stdout)?.[1], "a line to stdout"),
	};
}

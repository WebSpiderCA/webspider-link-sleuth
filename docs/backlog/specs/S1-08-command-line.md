# S1-08: Command line and build

`webspider check` and `webspider mirror`, and `npm run build`, which makes the program that ships. Uses S1-07's
`CheckProcessor` and S1-10's `MirrorProcessor`. S1-11 (app server) uses the settings reader below and adds
`webspider gui`.

## Settings, shared with the app server

For S1-11: these are ready to use, and don't depend on the command line.

| File | What |
|---|---|
| `src/types/options.ts` | `RawOptions`, `RunPlaces`, the types of the defaults and limits |
| `src/lib/optionLimits.ts` | `CHECK_DEFAULTS`, `MIRROR_DEFAULTS`, `NUMBER_LIMITS`. Imports nothing, so the screens can use it too |
| `src/lib/runOptions.ts` | `parseCheckOptions(raw, places)`, `parseMirrorOptions(raw, places)`: from what somebody gave to the settings the processors want |
| `src/lib/optionError.ts` | `OptionError`, with `getOption()` and `getProblem()`; `quoteValue(text)` |

```ts
const places = { outputDir, browser: { name, path }, profileDir }; // Chosen by us, never from a request.
const options = parseCheckOptions(request.options, places); // Throws an OptionError: answer 400.
await new CheckProcessor(logger, options, { signal, onEvent }).runCheckAction();
```

- **`raw`** has the names of `CheckOptions` and `MirrorOptions`: `startUrls`, `depth`, `delayMs`, `checkAnchors`, … Its
  values can be of their own type or texts, as a form or the command line gives them: `5` or `"5"`; `104857600` or
  `"100m"`; `["png", "jpg"]` or `"png,jpg"`. On and off are `true` and `false` only.
- **`headers`** is a list of `"Name: value"`, and **`cookies`** one of `"name=value"`. A later header replaces an earlier
  one with the same name.
- **What is left out, or an empty text,** gets its default. `depth: null` is no limit; any other null is refused.
- **`outputDir`, `browser` and `profileDir` aren't settings:** in `raw` they are refused, as is every name we don't
  know. A request can therefore never name a program or a folder. S1-11 picks the browser from `findBrowsers()`.
- **An `OptionError`** is about the first setting that is wrong. `getProblem()` is the rest of a sentence: put the
  setting's label before it, as in "Time limit must be a whole number of milliseconds from 1000 to 3600000, not "30"."
  Neither it nor `message` holds a header's or cookie's value, or an address's login.
- Everything that can be known to be wrong without a browser or the disk is found here.

### Limits

The prototype had only lower ones.

| Setting | From | To | Why |
|---|---|---|---|
| `depth` | 0 | 1,000,000 | As many clicks as there can be addresses |
| `concurrency` | 1 | 32 | Each can be an open page in Chrome |
| `delayMs`, `waitMs` | 0 | 1 hour | |
| `timeoutMs` | 1,000 | 1 hour | `--timeout 30` is nearly always meant as seconds, and then every link looked broken |
| `maxUrls` | 1 | 1,000,000 | About 2 GB of memory |
| `maxFileBytes`, `maxTotalBytes` | 1 | | |

## Commands

| Typed | Does | |
|---|---|---|
| `webspider check <address> [more] [options]` | Checks a site's links | Kept |
| `webspider mirror <address> [more] [options]` | Saves a copy of a site | Kept |
| `webspider`, `--help`, `-h`, `help [command]`, `<command> --help` | Help. For the program it is now short; each command has only its own options | Changed |
| `webspider --version`, `-v`, `version` | The version | Kept |
| `webspider gui [--port <n>] [--no-open]` | Opens the app: see S1-11's spec | Kept, but in the user's own browser |

## Options

Kept from the prototype with their meaning and defaults, unless the last column says otherwise. "Both" is `check` and
`mirror`.

| Option | For | Default | |
|---|---|---|---|
| `-o`, `--output <folder>` | both | `webspider-out/<command>-<host>-<date>-<time>` | |
| `-d`, `--depth <n>` | both | check: no limit; mirror: 5 | |
| `-c`, `--concurrency <n>` | both | 4 | At most 32 |
| `--delay`, `--timeout`, `--wait <ms>` | both | 100, 30000, 0 | Whole numbers, at most an hour. `--timeout` at least 1000 |
| `--max-urls <n>` | both | 5000 | At most 1,000,000 |
| `--include`, `--exclude <pattern>` | both, repeatable | | |
| `--same-domain`, `--ignore-robots`, `--ignore-https-errors`, `--headed` | both | off | |
| `--user-agent <text>` | both | Chrome's, with this tool's name | |
| `--lang <code>` | both | en-US | A wrong one is refused; it used to fail on every page |
| `--browser <name\|path>` | both | the first one found | |
| `--profile <folder>` | both | | |
| `--header "Name: value"` | both, repeatable | | Refuses the headers Chrome sets itself (below) |
| `--cookie "name=value"` | both, repeatable | | One cookie each |
| `--header-file`, `--cookie-file`, `--url-file <file>` | both, repeatable | | **New** (see "Secrets") |
| `--verbose`, `--quiet`, `--json` | both | off | `--quiet` still prints the summary |
| `--block-media` | both | off | Changed: a mirror took it and ignored it |
| `--no-external`, `--no-anchors`, `--check-mailto` | check | off | `--no-anchors` works now |
| `--fail-on-broken` | check | off | Changed: also counts invalid addresses and pages whose links couldn't be read. Not blocked links |
| `--no-parent`, `--span-hosts`, `--no-convert-links`, `--no-host-dirs`, `--skip-existing` | mirror | off | |
| `--accept`, `--reject <ext,ext>` | mirror | | Changed: repeatable, and something that can't be an extension (`*.png`) is refused |
| `--max-size <size>` | mirror | 100 MB | Changed: `check` took it, but it downloads no files |
| `--max-total-size <size>` | mirror | 5 GB | **New** |

- The last value counts when an option that isn't repeatable is given twice, as before.
- **Changed: an empty value is refused.** `--output "$FOLDER"` with a variable that isn't set used to write elsewhere
  without a word.
- **Headers Chrome sets itself** (`Host`, `Referer`, `Sec-…` and the others the Fetch standard forbids) are refused.
  Tried in Chrome: it leaves the user's out without an error, while our own requests would send them.

## Exit codes

| Code | When | Prototype |
|---|---|---|
| 0 | Done, whatever was found | 0 |
| 1 | Done, and `--fail-on-broken` found something | 1 |
| 2 | The command line is wrong. Nothing was started | 2 |
| 3 | It failed: there is no browser, it didn't start or stopped halfway, a file couldn't be written, a mirror saved nothing at all, a check could read no page, or an error nobody expected | 2, or 0 for the mirror |
| 130 | Cancelled, also when something broken was found by then | 130, without a result |

A browser that is missing is wrong usage (2) only when `--browser` names it. With none installed, or a wrong
`CHROME_PATH`, the computer is the problem, so that is 3.

A check that could read no page gives 3 since the sprint's leftover nits sweep. With `--fail-on-broken`, something broken
still gives 1. A start address that is a file, such as a PDF, isn't a failure.

Failure gets its own code so that a build server can tell a mistyped option from a site that couldn't be checked. S1-06
suggested 1 for a report file that can't be written; that would look like broken links.

## Design

`src/index.ts` only puts the pieces together: read the command line, get the settings, run the processor, print the
summary, give the exit code. **For `webspider gui`:** add `"gui"` to `CommandName` and `COMMAND_NAMES`, its options to
`FLAGS`, its text to `commandHelp.ts`, a kind of its own to `RunConfig`, and its branch to `runCommand`. `CancelSignals`
works for it as it is.

| File | What |
|---|---|
| `commandFlags.ts` | `FLAGS`: one table of every option, with its help text and the setting it gives |
| `commandLine.ts` | `parseCmdArgs`: what was typed. Node's `parseArgs`, not strict: its own messages repeat values |
| `nearestName.ts` | `findNearestName`: "Did you mean …?" |
| `commandConfig.ts` | `getRunCfg`: reads the files, checks the settings, then finds the folder, browser and profile |
| `settingsFile.ts` | `readSettingsFile`: one setting a line |
| `commandHelp.ts` | `renderHelp`: from `FLAGS` and the defaults, 80 columns, plain ASCII |
| `exitCodes.ts` | The codes and what the help says about them |
| `progressView.ts` | `ProgressView`: the live line, or plain lines |
| `cancelSignals.ts` | `CancelSignals`: Ctrl+C and the like |
| `runSummary.ts` | The summary for people, for `--json`, and the exit code |
| `errorDetails.ts` | Message, stack and causes of an error, without secrets |

### Messages

- **Results go to stdout, progress and problems to stderr.** So `webspider check … > result.txt` still shows progress.
- **A wrong command line** gives one line on stderr, no help after it, exit code 2, and nothing is started or written.
- **Progress** is one line that changes in a terminal: counts and time, never an address. In a pipe, on a build server
  (`CI` is set) or in a "dumb" terminal, it is a plain line at each step and every 10 seconds, also
  while nothing happens. With `--quiet` or `--json` there is none.
- **No colours at all,** so `NO_COLOR` is respected without looking at it.
- **Text from pages** reaches the terminal only through the logger, which makes it one line without control characters.
  `--json` escapes the few that JSON would leave.
- **When nobody reads the output any more** (`| head`), the run goes on and the report is written.

### Secrets

- What is on a command line can be seen by other users of the computer, and the shell remembers it. The help says so, and
  offers `--header-file`, `--cookie-file` and `--url-file` (an address can hold a login): one a line, `#` for notes.
  They are options of their own, not `--header @file` as in curl, because `@` means something else in PowerShell.
- A file that is missing or empty is refused: going on would check the site as somebody who isn't signed in.
- No message repeats the value of a header or cookie, or what comes before an `@` in an address, also when it was given
  to the wrong option.
- Options that take a path (`--output`, `--profile`, `--browser` and the three files) refuse an address, with or without
  its scheme. The messages about files that follow, and a folder with that name, would show its login. A path with a
  `:` and an `@` anywhere after it can therefore not be used, but for a drive's `:`. On Windows no name can have a `:`.
  One letter, `:` and a slash at the start is always a drive, so a login that starts like that (`a:/…@`) isn't seen.
- A wrong `CHROME_PATH` or `BROWSER_PATH` is named without its value, which nothing has checked.

### Ending

- **The first Ctrl+C** cancels the run: the browser closes and what was found is written. **The second one** ends the
  program at once; Playwright ends the browser when the program exits. `SIGTERM`, `SIGHUP` (a closed terminal) and
  Ctrl+Break count too.
- A second one within half a second is the same one: npm passes on what the terminal has sent already.
- Once the result is there, signals do nothing for the last moment, or they would replace the exit code.
- A browser that doesn't close is given 15 seconds (S1-05). The program then ends by itself after 5 more, and takes the
  browser with it.
- An error nobody handled ends the program with 3. Node's own code is 1, which means broken links here.

## The build

`npm run build` runs `scripts/build.ts`: esbuild makes `bin/webspider.js` from `src/index.ts`. `scripts/bundles.ts` has
the list of bundles, for S1-11 to S1-13 to add to.

- `playwright-core` and `parse5` stay in `node_modules`: the first loads its own files by path, the second gains nothing
  from being copied, and both keep their licences. A test checks that the bundle needs nothing but `dependencies`.
- `keepNames` is off, or no page could be read (S1-02). A check of the fixture site with the built program guards it.
- `npm run dev -- check <address>` builds and runs that bundle.
- The end-to-end tests build it first (`test/fixtures/buildProgram.ts`), so they never test an old one.

## Defects in the prototype

**Run** = reproduced; **Read** = seen in the code. Each has a test.

| Defect | How |
|---|---|
| Run with `tsx`, no page can be read, and the check says there are no links | Run |
| `--no-anchors` does nothing | Run |
| A header, cookie or address that is wrong is repeated in the message, password included | Read |
| Headers that Chrome sets itself are left out without a word | Run |
| Ctrl+C ends the program without a report | Read |
| When the reader of the output goes away, the program ends without a report | Read |
| A failure has the same exit code as a wrong option | Read |
| A mirror that saved nothing ends with 0 | Read |
| `--fail-on-broken` passes over invalid addresses, and over pages that couldn't be read | Read |
| `--block-media` with `mirror`, and `--max-size` with `check`, do nothing | Read |
| `--timeout 30`, meant as seconds, makes every link look broken | Read |
| `--accept ","` and `--accept "*.png"` do nothing, or leave out everything | Read |
| An option with an empty value counts as not given | Read |
| A mistyped option gives 60 lines of help, with the message above them | Read |

## Tests

Unit tests per module. End to end, with the built program as a child process: `test/e2e/commandLine.test.ts` (results,
exit codes, wrong usage, secrets, control characters, pipes) and `test/e2e/programEnd.test.ts` (Ctrl+C, the second one, a
browser that doesn't close, an error nobody handles). After each of the latter no browser may be left: it is known by
its temporary folder, which is in its command line.

**A real Ctrl+C on Windows:** Node's `kill("SIGINT")` ends a program there without asking it. The tests start it from a
small PowerShell script in a hidden console and send that console the event. Programs started in the background, as
agents and some build servers do, ignore Ctrl+C and pass that on to what they start, so the script turns that off first.

## Known limits

- The automatic tests of the live line use a made-up terminal. It was tried by hand in a real Windows console, 50 and
  120 columns wide: one line that is redrawn in place, with messages above it and nothing left of it at the end.
- Closing the terminal window on Windows gives a program about ten seconds, too few to write a very large report.
- The help is in English only, as everything else.

## S1-08 review (PR #11)

| # | Finding | Outcome |
|---|---|---|
| 1 | A wrong `re:` pattern is repeated with the login in it, also in the `OptionError` | Fixed in `urlFilter.ts` |
| 2 | `name:password@` given to an option that takes a path is repeated | Fixed: refused before anything is started. Not in `redactText`: it also cleans the texts of reports and the log, where `name:text@` is seldom a login |
| 3 | In a pipe, no progress while one page is slow | Fixed: a clock, as in a terminal |
| 4 | No browser on the computer ends with 2 | Fixed: 3 |
| 5 | A test depends on a fixed two seconds | Fixed: the error waits for a file the test makes. The old one also passed for the wrong reason: `NODE_OPTIONS` had dropped its quotes |
| 6 | `npm run dev … --json` has a line of the build before the JSON | Fixed: it goes to stderr. npm's own lines need `npm run dev --silent` |
| | Nits: a bare `1024`; the label of an address from `--url-file`; the second reading of the settings; the text at Ctrl+C before the browser starts; line separators and direction marks in `--json` | Fixed |
| | Nit: `parseArgs` without `default` and `multiple` | By design, and now said in the code: only its tokens are used, and the defaults are shared with the app |
| | Ours: "1 broken anchors" | Fixed wherever a count is printed: summaries, progress, messages, the HTML report |

Beside 2: `--header-file`, `--cookie-file` and `--url-file` no longer repeat a name that looks like a header or cookie.

**Fix check 1:** 2 was fixed for a value that starts with the login only. Now also for `./name:password@` and any other
folder before it, and the same for headers and cookies.

**Fix check 2:** the first `:` counts as a drive's only after one letter at the start, so `:password@`,
`name:/password@` and `X-Key:/value` are found too. It asked for paths such as `out/a:b/c@d` to work.

**Fix check 3:** they can't: a password can hold a `/`, so nothing tells that path from `out/name:pass/word@host`,
which was then repeated. By design, every path with a `:` and a later `@` is refused, `//name:` ones too. A folder can
be renamed; a password in a build server's log can't be taken back.

**Fix check 4:** a line break between the `:` and the `@` got past the pattern, whose `.` stops there. The rule is now a
plain search for the two characters, not a pattern, so what is between them can't matter. The test tries slashes, spaces,
tabs and every kind of line break, after ten starts, drives too. Beside it: `CHROME_PATH` and `BROWSER_PATH`, whose
value was repeated. From S1-11's review: `parseSwitch` took null as left out.

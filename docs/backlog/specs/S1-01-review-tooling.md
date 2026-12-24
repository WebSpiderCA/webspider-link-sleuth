# S1-01: review tooling

**What it does:** runs one `omp` code review (or fix check) of a pull request in a separate checkout, notices when it
hangs, and starts it again up to twice. It is adapted from a runner the owner already uses in another project, not
from the prototype. How to use it is in `docs/rules/code-reviews.md`, "Running `omp`".

| File | Role |
|---|---|
| `tools/omp_watch.ps1` | `start`, `wait` and `retry`, and everything particular to `omp` |
| `tools/review_watch.psm1` | State file, logs, ROGUE checks, hang detection, the three-run escalation |
| `tools/review_worktree.sh` | Slots and the reviewer's worktrees, with their packages |
| `tools/omp-reviewer.md` | The reviewer's instructions, added to `omp`'s system prompt |
| `tools/omp-config.example.json` | The shape of the local settings file |
| `tools/omp_watch_test/` | Scenario tests with a stand-in for `omp` |
| `tools/.gitattributes` | LF for bash scripts, so they run whatever `core.autocrlf` says |

## Kept

`start` / `wait` / `retry` and their exit codes; a hang after 20 minutes of silence, 45 while a command runs, 60 minutes
in all; run 2 at once, run 3 after a pause, then the abort; the ROGUE checks; a slot and a detached worktree at the pull
request's head; `gh` off the reviewer's `PATH`; tokens, cost, commands and outside reads taken from `omp`'s session
files; the review file copied back.

## Changed

| Change | Why |
|---|---|
| Only a pull request on this checkout's `origin` is accepted | The runner serves this repository |
| Pull requests from forks are refused | The repository is public. A review runs the change's tests, and the reviewer approves its own commands, so a stranger's code would run on the owner's machine |
| Executable, model and thinking level come from `.run/omp-config.json`, which is git-ignored | They are the owner's own choice and not for a public repository. Reruns keep the ones the step began with |
| State, slots, worktrees and logs are in the main checkout's `.run/` | They can't collide with another project's, and every worktree sees the same ones |
| An abort prints `ABORTED` with its details file; no email | The agent that waits on the run reports it |
| One reviewer and one instructions file; no `pi`, no queue | `pi` isn't used this sprint |

These are faults in the original that came up while adapting it:

- A review file that a hung run left behind could come back as the next run's result. The files are now reset before
  each run and copied back only from a run that ended by itself.
- A second `wait` after `DONE` checked the worktree again, although another review might already be using it.
- A refusal inside `wait` or `retry` for a run that doesn't exist printed nothing.
- Stopping a run could also stop an unrelated process whose dead parent had the same id.
- A hang was only noticed when a `wait` came to its own end.
- A run that `omp` cut off at its time limit counted as done, with whatever it had written of its review.
- A rerun that couldn't be started was announced as started, and the next `wait` called it done.

## Decisions

- **Packages: `npm ci --ignore-scripts` on every take**, with no link to another checkout and no reuse. A link would
  share one folder between reviews and could belong to another lock file; reuse needs a stamp, and an earlier reviewer
  could have changed what it vouches for. A clean install costs some seconds from npm's cache, against a review of up to
  an hour. A lock file that doesn't match `package.json` refuses the review with npm's message.
  `--ignore-scripts` means a package that downloads something when installed (Electron) comes without it: such a test
  can't run in a review until its part decides how.
- **No `package.json`, or no lock file:** nothing is installed, and the reviewer is told to run no npm scripts.
  `node_modules` is then an empty folder on purpose. npm uses the nearest folder upwards that has a `package.json` or
  a `node_modules`, and the review worktrees are inside the main checkout, so without it `npm test` would test the main
  checkout.
- **The worktree is wiped at each take** (`git clean -ffdx`): packages, builds, scratch and review files. `git` and Git
  Bash's `rm` remove a Windows junction without touching what it points to; a test covers it.
- **`AGENTS.md` may be read, as the standard to judge the code by.** The original forbade it, but here it holds the
  coding standard. Its instructions stay another agent's.

## Known limits

- An import of a package that `package.json` doesn't declare can still be found in the main checkout's `node_modules`,
  because Node looks upwards. CI, which has no folder above, catches it.
- The outside-read check sees absolute paths, not ones that begin with `../`. The commands check covers those.
- Windows only (PowerShell 5.1 and Git Bash).

## Tests

`powershell -NoProfile -File tools/omp_watch_test/run-test.ps1` runs them all in about 15 minutes; `-Only O2,O14` runs
some. They use a scratch repository under `.run/`, never the real `omp`, `gh` or the network, and stop only processes
they started. They aren't part of `npm test`: they need Windows and `package.json` belongs to S1-02.

| Case | Covers |
|---|---|
| O1 | Start, wait, done, with no `package.json` |
| O2 | Refusals: repository, fork, each settings key, `omp`, model, missing files |
| O3 | Two reviews at once |
| O4 | Hang, run 2, run 3, abort |
| O5, O9, O10 | ROGUE lines; `omp`'s own worker process is neither rogue nor a running command |
| O6 | Retry after done |
| O7 | Base branch already deleted |
| O8 | Session files that can't be read |
| O11 | Which review files come back |
| O12 | Started from another worktree |
| O13 | Slots: take, release, list, ended lease, all taken |
| O14 | Packages: installed, replaced, none, mismatched; the wipe and junctions |
| O15 | The limit in minutes, with a `wait` watching and without |
| O16 | A hang and a stall in the middle of a long `wait`; reruns that can't start |
| O17 | ROGUE: a second review of the same pull request |
| O18 | Paths outside the worktree: used, or only quoted |
| O19 | Stopping a run whose process has just ended |

## S1-01 review (PR #2)

The first real run of the script: one run, 12 minutes, every command on the allowlist. It found `omp`'s session files,
tokens, cost and commands as expected. Its one ROGUE line was false (the first row).

| Finding | Outcome |
|---|---|
| Found in use: a path quoted in the review file's own text, or in a `grep` pattern, was a ROGUE read | Fixed. Text written to a file and quoted `grep` patterns aren't read as paths; the paths written to and searched still are (O18) |
| 1. A hang is only noticed when `wait` ends | Fixed: checked every 15 seconds, two rounds in a row (O16) |
| 2. A rerun that doesn't start is announced as started, then as done | Fixed: it is a failed run (O16) |
| 3. A run cut off by `omp`'s own limit counts as done | Fixed: `omp`'s limit is 5 minutes longer, and a run that wrote its last after its limit has failed (O15) |
| 4. Stopping a run whose process has just ended takes any child of that id | Fixed (O19) |
| 5. One settings overlay for all runs | Fixed: one per tag (O3). Its other claim, a slot left held, is wrong: the script goes on after that error |
| 6. With no session records, an empty commands file reads as "no commands" | Fixed: the note says so and no file is named (O8) |
| 7. A pull request with no word on being from a fork is accepted | Fixed: refused (O2) |
| 8. The reviewer is told the watchdog stops scripts it doesn't look for | Fixed in the wording: the commands check finds those |
| 9. `..` in an absolute path passes the read check | Fixed (O18) |
| 10. A limit of 0 or a fraction | Fixed: 0 is refused, a fraction is rounded up for `omp` (O2, O15) |
| Test gap: no test of a second review of one pull request | Added (O17). `wait` now looks at once, then every 2 minutes |

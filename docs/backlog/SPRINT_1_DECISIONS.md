# Sprint 1: decisions to review

Sprint 1 runs unattended. When a choice came up without the owner, the recommended option was taken and written here.
The owner's own decisions are in `SPRINT_1_PLAN.md`; smaller technical choices are in each part's spec.

**To review:** write `OK`, or what to change, in the Owner column. "To undo" says how much work a change is.

## Decisions

| # | Date | Part | Decision | Why | To undo | Owner |
|---|---|---|---|---|---|---|
| 1 | 2026-12-23 | S1-02 | The tests run on GitHub for every pull request, on Windows and Linux with Node 22, 24 and 26 | The plan's recommendation; free for public repositories | Easy: one workflow file | |
| 2 | 2026-12-23 | S1-02 | `parse5` reads HTML instead of `cheerio` | `cheerio` brought 9 known security advisories (8 high); `parse5` brings none and does what the mirror needs | Easy until S1-09 is built, then moderate | |
| 3 | 2026-12-23 | S1-02 | TypeScript 6.0, not 7 | The lint tools don't accept 7 yet | Easy, once they do | |
| 4 | 2026-12-23 | S1-02 | Node 22.22.1 or newer, 24 and 26 are supported; older versions aren't | They are the versions the tests run on | Easy | |
| 5 | 2026-12-23 | S1-02 | The automatic formatter skips Markdown and `tools/` | It would rewrite every table in the docs | Easy | |
| 6 | 2026-12-23 | S1-01 | The review script refuses pull requests from forks | It installs packages and runs a reviewer on the owner's computer, so a stranger's code shouldn't reach it | Easy, but not advised | |
| 7 | 2026-12-23 | S1-01 | The check for a reviewer reading outside its own copy catches honest mistakes only; a reviewer that hides a path on purpose isn't caught | Guarding against a hostile reviewer would take far more code; it already runs without GitHub access | Moderate | |
| 8 | 2026-12-23 | S1-01 | After an alarm, a failed review run is still rerun, although the part stops | It wastes at most one run and keeps the script simpler | Easy | |
| 9 | 2026-12-23 | S1-01 | The review script's own tests (about 15 minutes) run by hand, not on GitHub | They need Windows PowerShell and long waits, and the script seldom changes | Easy | |
| 10 | 2026-12-23 | Sprint | S1-04 started before S1-01 was merged | It needs only S1-02; the plan allows an early start then | Nothing to undo | |

## Planned, unless the owner objects first

| # | Part | Decision | Why |
|---|---|---|---|
| P1 | S1-05 | Add the tool's name to its Chrome-like user agent; `--user-agent` still overrides it | Site owners can recognise it and let it through |
| P2 | S1-07 | Links just past `--depth` are checked, but not crawled | Otherwise they are left out of the report without a word |

## Review alarms cleared

The review script prints a `ROGUE` line when a reviewer seems to go outside its own copy of the project. Each one is
checked against the reviewer's recorded actions. A real one stops that part until the owner decides.

| Date | Part | Flagged | Finding |
|---|---|---|---|
| 2026-12-23 | S1-01 review | A path with `../../secret` | False: an example in the text of its own review file |
| 2026-12-23 | S1-02 review | `C:\\Code` | False: part of a search for leaked private paths |
| 2026-12-23 | S1-01 fix check 1 | Five paths under `C:/outside` and `C:/inside` | False: made-up test data; none of them exists |

**One slip:** the S1-01 agent judged its own alarms false and carried on, instead of stopping as
`docs/rules/code-reviews.md` says. They were checked independently afterwards.

## Waiting for the owner

- Merging `backlog-sprint-1` into `main`, the version tag and the release, when the sprint is done.

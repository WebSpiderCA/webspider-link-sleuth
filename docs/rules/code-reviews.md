# Code reviews of pull requests

Every PR Claude opens is reviewed by `omp`, then Claude handles the findings, then `omp` checks the fixes. Then `pi`
reviews it again in the background. `<n>` is the PR number and `<url>` its URL.

> **`omp` is set up; `pi` is not.** `omp`'s steps run through `tools/omp_watch.ps1` ("Running `omp`" below). The script
> and instructions for `pi` haven't been brought into this repository: skip its steps, and don't run `pi` directly.

## Before opening a PR

On the committed branch, run `npm run format:check` and `npm test`. Both must pass with no lint warnings beyond those
`AGENTS.md` allows.
- Fix what they find and commit first (formatting: `npm run format`).
- Never add an ignore, a disabled rule or a config change to get past a check without the user's say-so.
- Say in the PR's test plan that they passed. Run them again after step 2's fixes.
- A docs-only or release PR needs only what it touches.

## CI

Once the repository has a CI workflow, its result is a gate too: `CONFIRMED` or `APPROVED` needs the latest run green.
Read it once when each review step ends (`gh run list --branch <branch> --limit 1`); if it is still running, one
`gh run watch <id>` in the background. No polling. A failure the base branch already has isn't the PR's gate: name it
with the base's run id and fix it in its own PR. Until there is a workflow, say in the report that CI didn't run.

## The pipeline: `omp`, then `pi`

1. **`omp` first, as the gate:** steps 1–3 until confirmed or approved. The next item's build starts only then.
2. **`pi` second, in the background:** while the next item builds, `pi` reviews the whole PR (its diff against its
   base, `omp`'s fixes included) at its confirmed head, step 1 only, from its own worktree and never the checkout a
   build agent uses. Its findings are checked against the code and recorded in the part's spec
   (`<part> pi review (PR #<n>)`).
3. **Nothing is fixed in place:** the PR `pi` reviewed doesn't change.
4. **The batch:** a part's `pi` defects are fixed in one `<part> pi fixes` PR at the top of its stack once `pi` has
   reviewed the part's last item, with `pi`'s fix checks (step 3). Its nits go to the leftover nits sweep. A part's
   stack merges after its `pi fixes` PR is confirmed.
5. **The next part doesn't wait for `pi`;** only the part's merge does.

`omp` writes `REVIEW_FINDINGS_PR<n>-omp.md` and `pi` writes `REVIEW_FINDINGS_PR<n>.md`, in the repository's root.

## 1. Run the review

Once the PR is open, through the reviewer's watchdog (for `omp`, "Running `omp`" below), with this prompt (`<file>` is
the reviewer's findings file):

```
Please perform a code review of the current branch which is <url> please review the Pull Request to determine which branch it will be merged into and read the summary and test plan to determine what was done.  Write code review findings to a markdown file called <file>.
```

- Commit before each step. Don't change the tree while a reviewer runs, and check after it (`git log`, `git status`,
  the PR's comments).
- The reviewer only reviews. It writes only its findings file, and doesn't edit tracked files, commit, push or comment.
  If it does, stop the item and tell the user.
- Work only with the file, not the reviewer's output. If the file is missing, run the step again. A step that fails
  three times stops the item.
- Post the file to the PR.

## 2. Handle the findings

Read the whole file. Check every finding against the code: a finding can be wrong.
- **Fix it**, with a test that would have caught it where practical, or **record why not** (wrong, by design, not
  worth it) in the spec's review section (`<part> review (PR #<n>)`).
- **Fix the cause, not the symptom.** Look for the same mistake beside it (other callers, the other branch of the
  condition), and test that neighbouring case too.
- **The first review's nits are fixed too** (a name, a comment, a missing test), unless wrong or by design, even when
  it found no bug. A review of only nits still goes to step 3.
- Rerun the test gate, make one commit `<part> review fixes: <short list>`, and push.
- Report each finding (fixed, recorded or not changed, and why) and the tests to the user, and post the same as a
  **Review fixes** comment, even when no code changed.

## 3. Check the fixes (when step 2 changed code)

The same reviewer, with `<fix hash>` step 2's commit:

```
Please review <file> for the review findings of <url> to see if the issues have been fixed. Then review the changes made by commit <fix hash> (git show <fix hash>) for any new bugs they introduce, and list those separately as new findings.
```

- Post the answer as **omp fix check N** (or **pi fix check N** on a `pi fixes` PR), plus the file if it changed.
- **After a fix check only two kinds of finding get code:** a **defect** (product code that does the wrong thing, or a
  test that passes when the feature is broken) and a **failing gate**. Go back to step 2 for those. Everything else is
  a nit: record it in one line under `Leftover nits (fix check N)` in the spec's review section (file and line), post
  it in a **Review fixes** comment as "recorded", and change nothing. The sprint's leftover nits sweep fixes them.
- **Confirmed** = no defect and no failing gate left. At most five fix checks; then report what is open
  (`OPEN_AFTER_FIVE`).

## Running `omp`

**Once per machine:** copy `tools/omp-config.example.json` to `.run/omp-config.json` in the main checkout (git-ignored,
never committed) and fill it in. All three are required: `start` refuses and names the one that is missing.

| Key | Value |
|---|---|
| `exe` | The full path of `omp`'s executable, with `/` or `\\` between folders |
| `model` | The model as `omp`'s model list names it: `<provider>/<model id>` |
| `thinking` | The thinking level passed to `omp` |

**Every step**, in PowerShell, from the checkout that should receive the review file (`<tag>` names the step, e.g.
`s1-01-review` or `s1-01-fix1`; `<out-file>` e.g. `.run/logs/<tag>.out`):

```powershell
powershell -NoProfile -File tools/omp_watch.ps1 start <tag> <out-file> "<the prompt>"
powershell -NoProfile -File tools/omp_watch.ps1 wait <tag>
powershell -NoProfile -File tools/omp_watch.ps1 retry <tag> "<why>"
```

- `start` reads the PR from the URL in the prompt, makes a worktree at its head in the main checkout's
  `.run/review-trees/`, installs its packages, starts `omp` there and returns. It refuses another repository's PR, and
  one from a fork.
- `wait` blocks for up to 30 minutes. Start it in the background and make no call until its notification: no polling,
  no reading of the out-file meanwhile.
- `retry` is for a run that ended without a result, or one you see looping: it stops `omp` and starts the next run.
- Several steps may run at once, one per PR.

| Exit | Line | Do |
|---|---|---|
| 0 | `DONE` | Check the lines before it. `review file <path>` is the result. `note: no review file came back`: `retry` a review step; for a fix check the answer is in the out-file |
| 2 | `PROGRESSING` | `wait` again |
| 4 | `RERUN` | Run 1 failed and run 2 started. `wait` again |
| 6 | `THIRD_RUN` | Run 2 failed; after a pause, run 3 started. `wait` again |
| 5 | `ABORTED` | Run 3 failed. Report `OMP_FAILED` with the line and its details file, and stop |
| 1 | `refused: ...` | Nothing started. Fix what it names |

The watchdog calls hangs itself, as they happen while a `wait` runs, else at the next `wait`: 20 minutes with nothing
written, 45 while a command runs, or 60 minutes in all. A run
that failed and was rerun posts nothing and doesn't count as a fix check. State, session files, `failures.log` and
`rogue.log` are in the main checkout's `.run/omp-watch/`.

**A `ROGUE` line** means the reviewer went past its review: a commit, a changed tracked file, a new PR comment, a path
outside its worktree, or another review started. Stop the item and tell the user.
- `ROGUE read <path>` can also be a path the reviewer only quoted, for example in a script it wrote to test a rule about
  paths. Stop all the same, and report the line, the tool call behind it and whether anything outside was opened or
  written: whoever runs the sprint decides.

**The commands check:** `omp` may run only what `tools/omp-reviewer.md` lists. After every step, before posting
anything, read the file on the `commands` line (one shell command a line) and decide on each one that isn't on the list,
or that leaves the worktree through `..`:
- **Allowed:** it only reads inside the worktree, or writes only under `.run/tmp/` or `.run/logs/`. The result counts.
- **Banned:** it writes anywhere else, installs, uses the network or credentials, runs in the background, or runs code
  from outside the worktree. The result still counts, unless the command could have changed what `omp` saw (a file
  outside `.run/`, or `node_modules/`): then `retry` the step once.
- Name each one in the report: the command, allowed or banned, and why.
- `note: no session records read` comes without a `commands` line: the check can't be made. Say so in the report.

The runner's own tests, about 15 minutes, with a stand-in for `omp` (never the reviewer's to run):
`powershell -NoProfile -File tools/omp_watch_test/run-test.ps1`.

## Post to the PR

| When | Heading | Body |
|---|---|---|
| step 1 | `**omp review** of <hash>` / `**pi review** of <hash>` | the findings file |
| step 2 | `**Review fixes** of <hash>` | the findings table and the tests |
| each step 3 | `**omp fix check N** of <hash>` / `**pi fix check N** of <hash>` | the reviewer's answer, plus the file when it changed |

`<hash>` is `git rev-parse --short HEAD` then. Always a new comment, written to a scratchpad file and posted with
`gh pr comment <n> --body-file <file>`. Over 64,000 characters, cut it and say so.
- **The comments are public. Before posting, read the whole text** and replace every password, key, token, internal
  address and personal path with `[redacted]`, and say what was replaced. If one was posted, tell the user at once.
- **A security defect in released code isn't posted publicly.** Tell the user in chat first.
- If `gh pr comment` fails, tell the user and carry on.

## Review files stay local

`REVIEW_FINDINGS_*.md` files are git-ignored and never committed. The only place they go is a comment on their own PR.

# Brief for one backlog item

The template `docs/rules/backlog-run.md` gives each item's subagents. Claude fills in the `{{…}}` values, adds the
item's plan decisions, and keeps the filled copy in the scratchpad.

You do ONE stage of ONE backlog item: `{{STAGE}}` (`build`, `review-omp` or `review-pi`). Read the common sections and
your stage's section; skip the others.

## Item

- ITEM: {{ITEM}}
- Spec: `docs/backlog/specs/{{SPEC}}` · Plan: `docs/backlog/{{PLAN}}`
- Base branch (branch off it AND open the PR against it): `{{BASE}}`
- Your branch: `{{BRANCH}}` · Checkout: `{{CHECKOUT}}`
- Handoff file: `.run/handoff/{{ITEM}}.md` (git-ignored; the build stage writes it, the review stages read it first)

## Standing rules (every stage)

- **Code** follows `AGENTS.md`. Edits are surgical: change the lines the part needs, never rewrite a whole file to
  change a part of it, never drop comments. No features, options or abstractions beyond the spec.
- **Generated files** (`bin/`, `gui/app.js`, `electron/main.mjs`, `electron/preload.cjs`) are built from the
  TypeScript: never edit them by hand.
- **Test gate:** `npm run format:check`, then `npm test`. Tests crawl only the local fixture site, never a real one.
- **Staging:** only your own files, by path. Never commit `REVIEW_FINDINGS_*.md` or `.run/`. Commits you didn't make on
  your branch: don't push them, report them.
- **Push only your branch:** `git push -u origin {{BRANCH}}`. Never `main`, `--force` or tags. No AI attribution.
- **This repository is public:** redact secrets, internal addresses and personal paths in every commit and comment.
- **Waiting costs tokens.** Anything that may run past 2 minutes starts in the background; then make no call until its
  notification arrives, and read the result once. No wait loops, no polling.
- **Token budget:** the cost is calls × context. Batch related commands and edits, read big files by range, and don't
  reread an unchanged file. While building, run only what you are working on; run the full gate once when the code is
  done. Hand over at about 300,000 tokens of context in the build stage, 180,000 in a review stage: finish the step,
  commit, update the handoff file and report `HANDOVER`.
- **Walls:** after two failures with different causes on the same step, stop and report `BLOCKED` with the last error.
  Permission refusals are answers: report them.

## Stage: build

- If `{{BRANCH}}` already exists, an earlier agent stopped partway: continue from its commits; don't rebuild.
- **Step 0:** check the spec against the code. If the item depends on an open question or a choice only the user can
  make, commit nothing and report `SKIPPED` with the reason.
- **One PR per part, at most 6,000 added lines** (`git diff --shortstat {{BASE}}...HEAD`; deletions don't count). When
  the next piece would pass that, stop where what is built works and passes the gate on its own, open the PR, and
  record the remaining parts in the spec.
- Build, pass the gate, then `gh pr create --base {{BASE}} --head {{BRANCH}}` with a summary and a test plan. Never
  merge, and don't start a review.
- Write the handoff file (60 lines or fewer), then report `PR_OPEN`: the PR's number, URL, branch, base and head hash;
  what the item does; the files changed and their roles; decisions the spec doesn't record and anything fragile; the
  gate's commands and results; CI's state.

## Stages: review-omp and review-pi (`docs/rules/code-reviews.md`)

- Read the handoff file first; if it's missing, write it from the PR's description, comments and diff. Read the spec
  sections it names, and `git diff {{BASE}}...{{BRANCH}}`.
- **review-omp:** steps 1–3 until confirmed or approved. Sort every finding before your first edit. Post **omp review**,
  **Review fixes** and **omp fix check N**.
- **review-pi:** step 1 only, once, from a worktree of its own at the PR's confirmed head. Check each finding against
  the code and record it in the spec (`{{ITEM}} pi review (PR #<n>)`): defects for the part's `pi fixes` PR, nits for
  the sweep. The PR's code doesn't change. Post **pi review**. A `pi fixes` PR itself gets `pi`'s fix checks.
- **For each fix, test the case beside it** and name it in the **Review fixes** table ("neighbour: …"), or say why
  there is none.
- **A finding that needs a redesign:** edit nothing in that step, add the findings and your verdicts to the handoff
  file, and report `NEEDS_BUILD`. A finding that needs the user's choice: report `BLOCKED` with the choice.

## Report back (25 lines or fewer)

Only what a tool result in this run shows.
- **Status:** build: `PR_OPEN`, `SKIPPED` or `BLOCKED`. review-omp: `CONFIRMED`, `APPROVED` (no finding at all),
  `OPEN_AFTER_FIVE`, `NEEDS_BUILD`, `OMP_FAILED` or `BLOCKED`. review-pi: `RECORDED`, `PI_FAILED` or `BLOCKED`. Any
  stage: `HANDOVER`.
- **PR:** number, URL, branch, base, final short hash.
- **Results:** findings and outcomes, the tests, CI's latest run.
- **For the user:** anything they must do or decide.

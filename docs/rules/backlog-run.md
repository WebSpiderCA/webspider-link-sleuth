# Running a sprint's backlog

How Claude works through a sprint plan's parts, one PR at a time. The user can override any point in chat.

## Triggers

Any request to work through a sprint plan starts or resumes a run: "Please work on Sprint 3", "Continue sprint 3",
"carry on with the backlog". The plan is `docs/backlog/SPRINT_<N>_PLAN.md` and the branch `backlog-sprint-<N>`. If
either doesn't exist, ask.

## Start or resume

1. **Read** the plan's suggested order, Open questions and Decisions, and the parts' specs (`docs/backlog/specs/`).
2. **Read GitHub:** `gh pr list --state all --limit 100 --json number,title,state,headRefName,baseRefName`, and each
   sprint PR's comments (`**omp review**`, `**omp fix check N**`, `**Review fixes**`, `**pi review**`,
   `**pi fix check N**`).
3. **Classify each item:**
   - **done:** merged, or open and confirmed, or approved with no finding at all;
   - **in progress:** a branch or PR exists and its review is unfinished. Resume it at its step with a fresh agent of
     that stage; don't rebuild. A missing handoff file is rewritten from the PR's description and diff first;
   - **skipped:** it depends on an open question or needs the user's choice (note why);
   - **to do.**
4. **Tell the user in a few lines** what's done (PR numbers), in progress, skipped and why, and the order next. Then
   start without waiting, unless something needs the user.

## The run

- **One item at a time (or as the plan's Decisions say), in three stages, each a new subagent** briefed from `docs/backlog/AGENT_BRIEF.md` with its
  values filled in, plus the item's plan decisions. Keep each filled brief in the scratchpad and update it as rules
  change during the run. The build and review agents run on Opus at high effort.
  - **Build:** builds the item, passes the gate, opens the PR, writes `.run/handoff/<item>.md` and reports `PR_OPEN`.
    It doesn't start a review.
  - **review-omp:** starts from the handoff file and the PR's diff and runs `code-reviews.md` steps 1–3 until
    `CONFIRMED` or `APPROVED`.
  - **review-pi:** runs beside the next item's build. `pi` reviews the confirmed PR from its own worktree and the agent
    records its findings (`RECORDED`); the PR is unchanged.
- **`NEEDS_BUILD`** from a review agent starts a build agent for that step 2. Its brief names the findings file, the
  handoff file and the review agent's verdicts. It fixes every finding in one `<item> review fixes: …` commit, reruns
  the gate, pushes, posts **Review fixes**, adds to the handoff file and reports. A new review agent does the next fix
  check.
- **An agent that ends early** or reports `HANDOVER` is followed by a fresh agent of the same stage, from the handoff
  file and the PR's comments. Never resume a long one.
- **Waiting is free; checking isn't.** Every check rereads the whole context. Wait for the notification and make no
  calls meanwhile. Where nothing notifies, check once at the time it should be done, then no more often than every
  20 minutes.
- **Stacking:** the first item branches off the sprint branch and opens its PR against it. Each later item branches off
  the previous item's branch and PRs against that. Once the user has merged into the sprint branch, the next item
  starts from the sprint branch again. Never two builds on one checkout.
- **Start the next item only when** the current one's review-omp stage is `CONFIRMED` or `APPROVED`, after checking its
  PR state, comments and CI yourself (an agent's report is not proof). The next item doesn't wait for `pi`; a part's
  merge does.
- **Never merge a PR, make a release or push the sprint branch** unless the user asks in chat for that one time. An
  agent pushes only its own part branch.
- **Merging a stack** (when asked): retarget every PR above the bottom one to the sprint branch first, merge bottom-up
  with merge commits, then delete the branches. Never delete a branch an open PR is based on: it closes that PR.
- **Finish each PR's review before merging it.** Unfinished confirmation steps (recording the nits, the **Review
  fixes** comment) are done first, without asking.

## Stop and tell the user when

- a fix check still leaves something open after five rounds (`OPEN_AFTER_FIVE`);
- a reviewer fails three times (`OMP_FAILED`, `PI_FAILED`);
- an agent is `BLOCKED`, a permission check blocks a needed step, or a step needs the user's choice;
- the user asked to stop after an item.

## While it runs

- **Report each finished item:** PR, findings and outcomes, tests, CI, anything to check, what started next.
- **Record the user's decisions** in the plan's Decisions table and the spec, as `partner: …` commits on the sprint
  branch, from a separate worktree when an agent is using the main checkout.
- **Requests from another session** are confirmed with the user before they change the plan.

## At the end

When the plan's last part is merged, or the user asks to close the sprint, read `sprint-close.md` and `versioning.md`
whole before any close step. No close task starts until every PR is approved and merged.

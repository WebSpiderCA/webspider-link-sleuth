# Closing a sprint

How Claude closes a sprint once every part of its plan is done. Read `versioning.md` with it. The user can override any
point in chat.

## Before any close task

**Every PR is approved and merged** into the sprint branch, its branch deleted. If something waits on the user, say so
and wait. An item moved to the next sprint no longer holds the close up.

## The close tasks, in order

1. **Leftover nits sweep** (`sprint-<N>-leftover-nits`), started like any item: its own branch off the sprint branch,
   its own PR against it, and the review. Step 0 writes `docs/backlog/specs/sprint-<N>-leftover-nits.md`: every nit
   found by `grep -rn 'Leftover nits (fix check' docs/backlog/specs/`, as a table of part, PR, fix check, nit and
   outcome, each checked against the code first (gone or wrong: recorded, not changed). `pi`'s recorded nits are
   included. The rest are fixed, with a test where one would have caught it. Its own fix checks' nits wait for the next
   sprint's sweep. If there are none, that is one line in the plan's Decisions, and no PR.
2. **Unmerged code check**, after `git fetch --prune origin`; it changes nothing:

   | Look for | Command |
   |---|---|
   | Open PRs | `gh pr list --state open --limit 100 --json number,title,headRefName,baseRefName` |
   | Unmerged branches | `git branch -a --no-merged origin/backlog-sprint-<N>` |
   | Stashes | `git stash list` |
   | Worktrees | `git worktree list`, then `git status --short` in each |
   | The main checkout | `git status --short` |

   For each, read what it holds and compare it with the sprint branch; tell the user what it is and whether it matters.
   Merging, moving or deleting it is the user's choice, item by item.
3. **Version bump, the final test gate, the merge into `main` and the tag:** `versioning.md`.

No task is skipped without the user saying so.

## Tell the user

The PRs in merge order (number, item, branch, base, status), the items skipped and why, what the unmerged code check
found and what they decided, and anything open.

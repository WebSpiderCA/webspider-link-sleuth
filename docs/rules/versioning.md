# Version: one step per sprint

Read at a sprint's close, with `sprint-close.md`.

Each finished sprint raises the version one minor step (0.2 → 0.3 → 0.4 …); a major step (1.0 included) only when the
user asks. A sprint is finished when every part of its plan is merged into `main`, or moved and recorded as moved.

## Where the version is

`package.json` is the only place it is written by hand. These must always match it:

| Where | Form |
|---|---|
| `package.json` and `package-lock.json` | `X.N.0` (`npm version X.N.0 --no-git-tag-version` sets both) |
| An annotated git tag on the `main` merge commit | `vX.N` |
| The GitHub Release for that tag | `Version X.N: sprint <n>` |

The code reads the version from `package.json` through `VERSION` in `src/lib/appInfo.ts`. The build copies it into the
bundle, so build again after a bump or `webspider --version` prints the old one. Never write the version anywhere else
in the code or the docs.

## How

1. After the close tasks of `sprint-close.md`, open a `release-X.N` PR for the bump (`Version X.N: sprint <n>`). It
   doesn't get the review. Build, then check that `webspider --version` prints the new version.
2. **The final test gate** on the sprint branch with everything merged: `npm ci`, `npm run format:check`, `npm test`, and
   a desktop launch: `npm run gui` builds, downloads Electron the first time, and opens the window. Check a small site in
   it, then close it. Fixes go in a `sprint-<N>-gate-fixes` PR with the review; the merge waits for them
   or the user's decision. Record the result in the plan's Decisions.
3. The merge into `main` is the user's call. Then, with their OK:
   `git tag -a vX.N <merge commit> -m "Version X.N: sprint <n>: <one line>"`, `git push origin vX.N`, and
   `gh release create vX.N --verify-tag --title "Version X.N: sprint <n>" --notes-file <notes>`. The notes are written
   for the public: what changed, and the sprint's PRs. Record the tag in the plan's Decisions.

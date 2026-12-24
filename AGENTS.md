# WebSpider Link Sleuth

The main instructions for anyone, person or agent, working on this project.

## Where the docs are

This is the only doc in the root. Every other doc goes in `docs/`.

| Read | When |
|---|---|
| `docs/rules/backlog-run.md` | Before starting or resuming a sprint |
| `docs/rules/code-reviews.md` | Before opening a pull request, and for every review step |
| `docs/rules/sprint-close.md` and `docs/rules/versioning.md` | Before closing a sprint or changing the version |
| `docs/backlog/` | Sprint plans, specs and the agents' brief |

Read the file whole at that point: these aren't loaded automatically.

## Project rules

- **This repository is public.** No passwords, keys, tokens, internal addresses, personal paths or customer details in
  code, docs, commits, pull requests or comments.
- **Pushing:** push only a sprint part's own PR branch. Never `main`, never `--force`, never tags, unless the user asks
  in chat for that one time. The user merges.
- **Commits:** one line of at most 100 characters, `<part>: <message>`. Stage only your own files, by path (never
  `git add -A`). No AI trailers.
- **The test gate:** `npm run format:check`, then `npm test` (which runs lint, typecheck, the build and the end-to-end
  tests). Run it before opening a PR and again after review fixes.
- **Long output** goes to `.run/logs/<name>.log` (git-ignored); read its tail.

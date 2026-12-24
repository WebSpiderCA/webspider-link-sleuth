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
| `docs/README.md` | To use the tool. GitHub shows it as the front page. Change it with every option, message or limit it names |
| `docs/DESIGN.md` | Before changing how the parts work together. Change it with them |

Read the file whole at that point: these aren't loaded automatically.

## Project rules

- **This repository is public.** No passwords, keys, tokens, internal addresses, personal paths or customer details in
  code, docs, commits, pull requests or comments.
- **Pushing:** push only a sprint part's own PR branch. Never `main`, never `--force`, never tags, unless the user asks
  in chat for that one time. The user merges.
- **Commits:** one line of at most 100 characters, `<part>: <message>`. Stage only your own files, by path (never
  `git add -A`). No AI trailers.
- **The test gate:** `npm run format:check`, then `npm test` (which runs lint, typecheck, the build, the unit
  tests and the end-to-end tests). Run it before opening a PR and again after review fixes.
- **A new working copy** (a clone or a git worktree) needs its own `npm ci` first.
- **Running it:** `npm run build`, then `node bin/webspider.js check <address>`. `npm run dev -- check <address>` does
  both. `npm run gui` builds and opens the desktop window.
- **Long output** goes to `.run/logs/<name>.log` (git-ignored); read its tail.

# Coding standard

New code should be indistinguishable from existing code.

## Layout

| Where | What |
|---|---|
| `src/index.ts` | Command line entry point: shebang, arguments, config, orchestration, `main()`. Free functions only |
| `src/lib/` | One class, or one group of related functions, per file. The file is camelCase, the class PascalCase (`fooClient.ts` → `FooClient`) |
| `src/types/<area>.ts` | Types used by two or more files, one file per area. A type used by one file stays at the top of that file |
| `src/app/` | The app's screens, which run in a browser. Built into `bin/app/` |
| `electron/` | The app's desktop window. Only `main.ts` imports Electron: elsewhere, that import downloads it |
| `scripts/` | Development scripts, run with `tsx` |
| `test/e2e/`, `test/fixtures/` | End-to-end tests, and what they use |
| `tools/` | Review scripts (PowerShell and bash). ESLint and Prettier skip them |

- `src/index.ts` is the composition root: parse arguments → validate config → create logger → create clients →
  construct lib classes with their dependencies → run → clean up.
- **Client classes** wrap one external system and hold no business rules. **Processor classes** hold one workflow and
  depend on clients, never the reverse.
- Split files by responsibility. One over about 400 lines probably has two.
- Generated files are never committed or edited: `bin/`.

## Tools

- ES modules only. `tsc` only checks types; esbuild builds what ships. esbuild, `tsx` and Vitest strip types without
  checking them, so run `npm run typecheck` too.
- **`tsx` runs `scripts/`, never code that drives a web page.** It adds a `__name` helper to named inner functions, and
  a function Playwright sends to a page then fails there with `__name is not defined`. Run the app from its esbuild
  bundle, in development too, and never turn on esbuild's `keepNames`. Vitest doesn't add the helper.
- **Prettier** formats everything but Markdown, `tools/`, `package-lock.json` and generated files; never hand-format
  against it. Markdown lines wrap at 120.
- **ESLint** allows no warnings. Fix the cause; never disable a rule inline to get past one.
- Keep the ignores in `eslint.config.js` and `.prettierignore` in sync.
- **The pre-commit hook** (husky, lint-staged) formats and lints the staged files.
- **The version** is written only in `package.json`. Code imports `VERSION` and `APP_NAME` from `src/lib/appInfo.ts`.
- A new dependency needs a reason, its licence and its `npm audit` result in the pull request.

## Tests

- **Every module has unit tests** beside it: `src/lib/url.ts` → `src/lib/url.test.ts`. The same goes for `src/app/`,
  `electron/` and `scripts/`. A module of types only needs none. Vitest runs them: `npm run test:unit`.
- **End-to-end tests** run the tool or a real Chrome: `test/e2e/<feature>.test.ts`, `npm run test:e2e`.
- One file or one test: `npx vitest run src/lib/url.test.ts -t "part of the name"`.
- Import `describe`, `it` and `expect` from `vitest`. A test's name says what the code does:
  `it("keeps the query string")`.
- A fixed defect gets a test that fails without the fix.
- Tests use only the local fixture site, never a real one, and leave no files behind. Don't depend on the time, the time
  zone, the order of tests or a fixed port.

## Naming

| Thing | Convention | Examples |
|---|---|---|
| Classes, types | PascalCase | `CheckProcessor`, `CrawlCfg`, `LinkResult` |
| Functions, variables | camelCase, functions verb-first | `parseInput`, `runCheckAction`, `currentPage` |
| Booleans | `is…` / `has…` | `isFileWritable`, `hasPendingWrite` |
| Constants | SCREAMING_SNAKE_CASE | `MAX_PAGES`, `SECRET_KEY_PATTERN` |
| Union values | lowercase strings | `"pass" \| "fail" \| "skip"` |
| Environment variables | SCREAMING_SNAKE, `WEBSPIDER_` prefix | `WEBSPIDER_ELECTRON_SMOKE` |
| Unused parameters | leading `_` | `_event` |

Use the verbs consistently:

- `get…` derives or fetches a value. `find…` searches and returns `null` when nothing matches.
- `parse…` turns raw input into typed data. `validate…` checks without side effects.
- `run…` is a top-level workflow, `process…` handles items, `report…` prints status.
- `write…` changes output. `finalize…` writes, saves and summarizes.

## Imports

- No `require`. Type-only imports use `import type`, on their own line.
- Relative imports have no file extension (`"../types/crawl"`); JSON files keep theirs.
- Group imports with a blank line between groups: third-party, then Node built-ins, then local modules.
- Node built-ins use the `node:` prefix and named imports only.
- Export only what other modules or tests use.

## TypeScript

- Use `type` only: no `interface`, no `enum`. A fixed set of values is a string-literal union, extended by composition:
  `type Status = "pass" | "fail"; type ExtStatus = Status | "warn";`.
- No `any`. Use `unknown` and narrow it.
- Give every function and method an explicit return type, including `void` and `Promise<void>`. Callbacks passed inline
  don't need one.
- Wait for every promise, or handle its failure and make sure something waits for it before the work is reported done.
- Derive types instead of retyping them: `Awaited<ReturnType<Client["run"]>>`, `Omit<Cfg, "mode"> & { mode: string }`.
- Results with variants are discriminated unions: `{ valid: true } | { valid: false; reason: string }`.
- Annotate locals whose initializer doesn't show the type: `const items: Item[] = []`, `let cur: Item | null = null`.
- Return `null` for "searched, not found" and `undefined` for "not set". Use `?` only for genuinely optional fields.
- Narrow external data explicitly: cast to `Record<string, unknown> | undefined`, then read with `String(x ?? "")` or
  `typeof` checks. In filters, use type guards: `.filter((v): v is string => typeof v === "string")`.
- Use non-null `!` only right after a `has()`/`set()` that guarantees the value.
- Use `Map`/`Set` for lookups and membership, with composite keys as template strings: `` `${page}:${id}` ``.
- `const` by default, `??` for defaults, `?.` for optional chains, `for…of` for iteration.
- No magic numbers or strings. Name them as constants, with a comment saying where the value comes from. When mixing
  0-based and 1-based indexes, say which in the name or JSDoc.

## Classes

- Declare every field at the top with its type, and assign it in the constructor. No parameter properties.
- Constructor parameters: dependencies first (client, logger), then data, then optional parameters with defaults.
  Constructors only assign fields; no I/O, nothing async, nothing that throws.
- Always write `private` and `public` explicitly. Expose state through getter methods, not public fields.
- Workflow shape: `runXAction()` validates all input first, then calls `processXItems()`, which calls one step method
  per item; finish with `finalizeX()`. Step methods return `boolean` (`false` = already logged, stop):
  `if (!(await this.stepOne(item))) return;`
- Extract a helper the second time the same 3+ lines appear. Use a lookup table instead of a long `if` chain.
- Pass result accumulators in as parameters (`results: ItemResult[]`); don't store them on `this`.

## Comments

Every function, method and class gets JSDoc; test cases don't need it.

```ts
/**
 * Imperative summary starting with a verb. Further sentences explain behaviour, edge cases, and why.
 * @param name What it is for (no {type} braces; the signature has the type)
 * @return What true AND false mean, what null means, or "A promise that resolves when …"
 */
```

- Document every parameter, in signature order, with the declared name. Leave out `@return` for plain `void`.
- A small helper may use a one-line `/** … */`. A class's JSDoc gives its name, then its responsibility.
- Inline comments explain **why**, or record a fact about an outside system. Don't narrate obvious code.
- Comment every group of constants. Use `Defensive:` for checks that should never fire.
- No commented-out code. Keep JSDoc accurate when the code changes.

## Errors

| Situation | Do this |
|---|---|
| Fatal (bad config, missing file, bad arguments) | `throw new Error("What's wrong. How to fix it.")`. Never throw strings |
| Recoverable step failure | Log it with diagnostic state, then `return false` / `null` |
| Per-item failure in a loop | Record `{ id, status, reason }` and continue with the next item |

- A failure is never reported as an empty success: a page that can't be read is an error, not a page with no links.
- Use guard clauses and early returns, so the normal path stays least indented.
- Validate all input before anything with side effects, so work is never partly done. Check that output targets are
  writable before doing irreversible work.
- If shared state is broken, fail the current item and every remaining item with "not attempted", then stop.
- In catch blocks, narrow the error: `const msg = err instanceof Error ? err.message : String(err);`. Add a hint for
  known error codes, such as `EBUSY`/`EACCES` meaning the file is locked. An empty `catch { /* reason */ }` always says
  why.
- Cleanup goes in its own `try/catch` that logs its failure; then rethrow the original error.
- Set `process.exitCode = 1` instead of calling `process.exit()`, so async cleanup still runs. Call `process.exit(0)`
  only when the user cancels a prompt.
- At the top level, `main(…).catch(…)` logs the name, message and stack, then each `error.cause` in the chain, and sets
  the exit code.
- Give every loop driven by external state an upper bound (`MAX_PAGES`), and log an error when it's hit.
- Put irreversible operations behind a named, commented constant gate.

## Logging

- The log file gets everything. The console gets what the user needs to see; debug output only when `verbose` is on.
- A class with user-facing output has private `logInfo` / `logWarn` / `logErr` / `logDebug` wrappers that write to both
  the logger and the console.
- Prefix failures with `ERROR:` / `WARN:`. Give context as key=value, quoting strings: `` `id=${id} code='${code}'` ``.
  Show progress as `[i/total]`. Each item gets a status line; each workflow ends with a one-line summary.
- Never log secrets: passwords, tokens, keys, cookies, `Authorization` headers, or the user name and password in an
  address. Pass config through a function that replaces them with `<SECRET>`.

## Config and command line arguments

- Parse flags with `parseArgs` from `node:util`. Every option has a `type` and a `default`; repeatable options have
  `multiple: true`. Normalize the result field by field with `typeof` checks; never spread the raw values.
- Use three steps: `parseCmdArgs` (raw flags) → `getRunCfg` (defaults, required and mutually exclusive checks, narrowing
  strings to unions) → `getBaseConfig` (from the config file, environment and prompts).
- Precedence: command line flag > config file > default. For credentials: environment variable > config file > prompt.
- No new flag takes a secret. `--header` and `--cookie` can hold one, so their values never reach a log or a report.
- A JSON config file is a type with all-optional fields. Resolve it into a fully required type, and validate the type of
  each value.

## Before finishing

- [ ] The test gate passes.
- [ ] New and changed functions have accurate JSDoc. New constants are named and commented.
- [ ] New and changed modules have unit tests.
- [ ] No secrets in logs. Loops driven by external state are bounded. Tried by hand against the fixture site.

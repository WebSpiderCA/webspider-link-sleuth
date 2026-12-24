# S1-02: Foundation

Packages, TypeScript, lint, formatting, the unit test runner, CI, and the coding standard in `AGENTS.md`. No product
code except `src/lib/appInfo.ts`.

## Choices

| Choice | Why |
|---|---|
| **Vitest** runs the unit and the end-to-end tests, as two projects in `vitest.config.ts` | It reads TypeScript and imports without file extensions as they are, which Node's own runner can't; one runner for both; and it leaves functions as written (below). Node's runner would need `tsx`, which has the defect below |
| Unit tests sit beside the module, `<module>.test.ts` | A module without tests is easy to see. The bundles start from the entry points, so tests never ship |
| **TypeScript 6.0**, not 7 | `@typescript-eslint` 8 accepts versions below 6.1 only |
| `moduleResolution: "bundler"`, not `"node"` | TypeScript 6 deprecates the old setting. Imports look the same |
| **ESLint 10**, one flat config | Current version. `any` is an error, not a warning, since lint allows no warnings |
| Lint also checks `type` over `interface`, `import type`, return types, and promises nobody waits for | The standard's own rules, cheap to turn on while there is no code. The last one catches the "report written before the mail checks finish" kind of defect |
| Prettier leaves Markdown alone | It pads every table to its widest cell. It would rewrite the present docs, `docs/rules/code-reviews.md` included, and two builders would clash over tables |
| ESLint and Prettier skip `tools/` | PowerShell and bash, plus a small test fake |
| Node `^22.22.1 \|\| ^24.0.0 \|\| ^26.0.0` | The versions CI runs. `lint-staged` needs 22.22.1. `@types/node` stays on 22, so newer functions don't compile |
| CI: Windows and Ubuntu, each with Node 22, 24 and 26 | Open question 1's recommendation. No secrets, read-only, actions pinned to commits |
| `npm test` calls `npm run build --if-present` | There is no build until S1-08, which adds the `build` script |
| `.gitattributes`: LF everywhere, except CRLF in checked-out `.ps1`, `.psm1`, `.psd1`, `.cmd` and `.bat` files | Every committed file already had LF, so nothing needed normalising |

From the owner's coding standard, "Converting JavaScript" is left out: this repository has none. "Tested by hand against
a real target" became the fixture site, and "never accept secrets as CLI flags" names `--header` and `--cookie`, which
the plan keeps, as the exceptions.

## Findings

### Functions sent to a page (for S1-05)

Playwright sends a function to the page as text. `tsx` always turns on esbuild's `keepNames`, which wraps named inner
functions in a `__name` helper that exists only in Node. Checked in a real Chrome:

| How the code runs | `const f = () => …` inside the function | In the page |
|---|---|---|
| `tsx` | `const f=__name(()=>…,"f")` | Fails: `ReferenceError: __name is not defined` |
| esbuild bundle, default options | unchanged | Works |
| Vitest | unchanged | Works |

- So `tsx` runs only `scripts/`. When S1-08 adds `dev`, it builds the bundle and runs that, never `tsx src/index.ts`.
- `test/e2e/inPageFunctions.test.ts` runs such a function in Chrome, so a runner that starts adding the helper fails
  the tests. It doesn't cover the shipped bundle: S1-08 adds an end-to-end check that `webspider check` finds links.
- In every setup, a function sent to a page can't use imports or anything declared outside it.

### `parse5` instead of `cheerio` (for S1-09)

S1-09 is the only part that parses HTML in Node, and the prototype used `cheerio` for it. `cheerio` 1.2.0, the newest
version, brings 9 advisories (8 high, 1 moderate) through `domutils`, `css-what` and `parse5` 7: a crafted page can use
up CPU or memory, or overflow the stack. No override set cleared them all without breaking it. The mirror only walks
the elements and changes attributes and `<style>` text, which `parse5` 8.1.1 does alone. `npm audit` now finds nothing.

Tried on a sample page: parsing, changing links and writing it back keeps attributes, comments, `<style>`, `<script>`,
SVG and `<template>` contents, and escapes new values. Four things S1-09 must handle, each with a test:

- **The doctype is shortened.** `serialize` always writes `<!DOCTYPE html>`, so a page with an old doctype changes from
  quirks to standards mode and can look different. Parse with `sourceCodeLocationInfo: true` and write the original
  doctype back from its source position.
- **`<noscript>` is plain text by default,** so links inside it aren't seen. Parse with `scriptingEnabled: false`.
- **`<template>` contents** are in the element's `content`, not its `childNodes`: walk both.
- **Walk with a loop, not recursion:** a crafted page can nest deeply enough to overflow the stack.

### Packages

- **Licences:** all allow this use. Runtime: `parse5` MIT, its `entities` BSD-2-Clause, `playwright-core` Apache-2.0.
  Development only: also ISC, BSD-3-Clause, BlueOak-1.0.0 and MPL-2.0 (`lightningcss`, through Vitest). None of
  those ships.
- **Electron** no longer downloads its program during `npm ci`; it does the first time it starts. S1-13's tests will
  need that download in CI.
- `npm ci` in any working copy sets Git's `core.hooksPath` to `.husky/_` for the whole repository, worktrees included. A
  working copy without its own `npm ci` has no such folder, so its commits run no hook.

## S1-02 review (PR #1)

No defects, two nits, both fixed:

| Finding | Outcome |
|---|---|
| `src/lib/appInfo.test.ts`: `PROJECT_ROOT`, `PRINT_APP_INFO` and `runFile` had no comment | Fixed: one line of JSDoc each |
| `AGENTS.md`: the Prettier line left out `package-lock.json` and generated files | Fixed: both named |

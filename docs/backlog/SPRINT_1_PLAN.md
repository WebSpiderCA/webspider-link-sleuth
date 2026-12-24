# Sprint 1 plan: rewrite the prototype, one reviewed part at a time

**Goal:** WebSpider Link Sleuth's link checker, site mirror and desktop app are written fresh by Opus in this
repository, tested, and released as version 1.0.0.

**Starting point:** a working prototype (version 0.2.0) written by another AI model. It has about 9,700 lines of our own
source, passes lint, typecheck and its 15 end-to-end tests, and has no unit tests. Those tests miss real defects, listed
below. The prototype lives outside this repository; each build brief gives its location.

## How each part is done

**Opus rewrites every module; no prototype code is copied in.** The prototype and its `DESIGN.md` show what the tool
does, not how to write it.

1. **Learn the behaviour:** read the part's prototype files and its `DESIGN.md` sections. List in the part's spec,
   `docs/backlog/specs/<part>.md`, what must be kept (commands, flags, report fields, results) and every defect found.
   The defects below are where to start, not the full list.
2. **Design it fresh:** decide the module's shape, its interfaces and how it will be tested, in the spec, before any
   code. Don't carry over the prototype's structure unless it is the best one.
3. **Write it** to `AGENTS.md`, without pasting from the prototype. Plain data, such as file type lists and browser
   install paths, may be reused once checked. Commands, flags and report fields stay the same unless the spec says why.
4. **Test:** every module gets unit tests, and every known defect gets a test that would catch it. Tests use only
   the local fixture site, never a real one.
5. **Review:** `omp` reviews the pull request under `docs/rules/code-reviews.md`, steps 1–3, until it is confirmed.

**Size:** at most 6,000 added lines per pull request, tests and lock file included. A part that would pass that splits.
**Order:** two builders at a time, in the lanes below.

## The parts

Sizes are estimates of added lines, tests included.

| Part | What gets written | Prototype files it replaces | Size |
|---|---|---|---|
| S1-01 | **Review tooling:** the `omp` review script, adapted for this repository | none (from our other project) | 1,500 |
| S1-02 | **Foundation:** packages, TypeScript, lint, formatting, unit test runner, CI, coding standard merged into `AGENTS.md` | config files | 3,400 |
| S1-03 | **Helpers:** URLs, CSS links, formatting, escaping | `url`, `css`, `util`, `typeGuards`, `appInfo` | 1,700 |
| S1-04 | **Crawl control:** robots.txt, work queue, per-site delay | `robotsParser`, `robotsManager`, `scheduler`, `hostThrottle` | 1,000 |
| S1-05 | **Browser:** find and launch Chrome, page pool, link extraction, the fixture site | `browserClient`, `pagePool`, `extract`, `fixture-server` | 1,900 |
| S1-06 | **Reports:** HTML, JSON, CSV, sitemap | `reportWriter` | 1,300 |
| S1-07 | **Link checker:** the crawl itself, split into testable pieces | `checkProcessor` | 2,500 |
| S1-08 | **Command line:** `webspider check`, and the build | `index` (check half), `scripts/build` | 1,600 |
| S1-09 | **Mirror links:** local file names, rewriting HTML and CSS | `pathRegistry`, `mirrorRewriter` | 1,200 |
| S1-10 | **Site mirror:** the download itself, and `webspider mirror` | `mirrorProcessor`, `index` (mirror half) | 2,900 |
| S1-11 | **App server:** the local server behind the app, with its security rebuilt | `guiServer`, `index` (gui half) | 2,400 |
| S1-12 | **App screens**, in the WebSpider brand | `gui/` (page, styles, script) | 3,500 |
| S1-13 | **Desktop window**, with the new icon | `electron/` | 800 |
| S1-14 | **Docs:** `docs/README.md`, `docs/DESIGN.md`, checked against what was built | `README.md`, `DESIGN.md` | 1,200 |
| S1-15 | **Dashboard:** the app's screens in the look and layout of the prototype's, with S1-12's features | `gui/` (the look) | 3,000 |

- `src/types/index.ts` isn't replaced whole: each part writes the types it uses. The checks in `test/run-tests.ts`
  are divided the same way, each rewritten with the feature it covers.
- Generated files (`bin/`) are never committed.

## Two builders in parallel

| Step | Builder A | Builder B | Why they can run together |
|---|---|---|---|
| 1 | S1-01 Review tooling | S1-02 Foundation | Different files; neither uses the other |
| 2 | S1-03 Helpers | S1-04 Crawl control | Both need only S1-02 |
| 3 | S1-06 Reports | S1-05 Browser | Reports need S1-03; the browser needs only S1-02 |
| 4 | S1-07 Link checker | S1-09 Mirror links | The checker needs S1-03 to S1-06; mirror links need only S1-03 |
| 5 | S1-08 Command line | S1-10 Site mirror | The mirror uses S1-07's shared crawl code. Its `webspider mirror` command is added last, once S1-08 is merged |
| 6 | S1-11 App server | S1-12 App screens | They agree the server's requests and replies first, in S1-11's spec |
| 7 | S1-13 Desktop window | S1-14 Docs | The docs are checked against the finished app last |

- **A step starts when** both parts of the step before are confirmed by `omp` and merged into the sprint branch, so every
  part branches off the sprint branch and its pull request goes straight into it. If one builder finishes early, it may
  take a later part whose needs are already merged.
- **Each builder has its own working copy** (a git worktree). Two builders never share one, and never change the same
  file at the same time.
- **To avoid clashes:** S1-02 installs every package the sprint needs, so no later part changes `package.json`'s
  dependencies or the lock file without saying so in its report. Shared types go in one file per area
  (`src/types/<area>.ts`), not one big file.
- **The first reviews** wait for S1-01: it is reviewed with its own script, then S1-02 is.

## Defects already found

**Run** = reproduced on a scratch copy of the prototype. **Read** = found by reading the code; the part confirms it with
a test first.

### Security (S1-11 and S1-13)

| Defect | How |
|---|---|
| The app's local server accepts commands from any website open in the user's browser: a request from another origin started a job | Run |
| That request can name any program on the PC as the "browser", and the server starts it | Run |
| Mirrored sites are previewed on the app server's own address, so a mirrored site's scripts can use the same commands | Read |
| The desktop window's "open folder" command opens any path it is given, programs included | Read |

S1-11 doesn't pass review without all of these: a secret per session on every command; `Host` and `Origin` checks; JSON
requests only; the browser chosen from the ones found, never a path from a request; and mirrored sites served from a
separate address that can't reach the commands. S1-13 limits "open folder" to the output folders of the app's own jobs.

### Wrong results

| Part | Defect | How |
|---|---|---|
| S1-03 | Spreadsheet reports don't neutralise text that starts a formula, so a crawled page can put a live formula in `urls.csv` | Run |
| S1-03 | File names with brackets or apostrophes break rewritten CSS links | Run |
| S1-03 | Log redaction leaves `Authorization` headers and cookies readable; addresses keep user names and passwords in reports | Run |
| S1-03 | 119.6 seconds is shown as "1m 60s" | Run |
| S1-04 | Rules for another crawler apply to us when its name contains "webspider" | Run |
| S1-04 | A `robots.txt` that fails with a server error counts as "everything allowed" | Read |
| S1-05 | In development mode link extraction fails on every page and is reported as success with no links | Run |
| S1-05 | The page pool opens more pages than its limit (3 with a limit of 1) | Run |
| S1-05 | On Windows, asking Chrome for its version when a profile is used may open a window instead of answering | Read |
| S1-07 | `--no-anchors` does nothing | Run |
| S1-07 | A link that answers `HEAD` with 404 but opens normally is reported broken | Run |
| S1-07 | Links past `--depth` are left out of the report without a word | Run |
| S1-07 | The report can be written before mail domain checks finish, marking good addresses broken | Read |
| S1-07 | Large files can be downloaded whole just to check a link, and responses stay in memory for the whole crawl | Read |
| S1-09 | Image lists (`srcset`) with commas in their addresses are cut into broken links | Run |
| S1-09 | Rewritten CSS keeps its old integrity hash, so browsers refuse it offline | Run |
| S1-09 | Pages in older character sets are saved as UTF-8 but still labelled as the old one, garbling accents | Run |
| S1-10 | Video sent in pieces is saved as its first piece only (1,000 of 50,000 bytes) | Run |

### Structure

- `checkProcessor` and `mirrorProcessor` are about 1,000 lines each and share start-up, clean-up and crawl code. S1-07
  makes the shared pieces; S1-10 uses them. Neither keeps a file over about 400 lines.
- The version number is written in two places. S1-02 makes `package.json` the only one and updates
  `docs/rules/versioning.md`.

## Notes for the parts

- **S1-01** drops the CMS databases, PHP and email. It needs its own worktree folder and slot names, because the
  original's would collide with the CMS reviews. No machine paths in the committed files. Its own pull request is the
  first one it reviews; until it works, no part can be confirmed.
- **S1-02** counts about 2,750 lines of `package-lock.json`. It adds `"license": "MIT"` and `"private": true` (which
  stops an accidental publish to npm), and `.gitattributes` for line endings.
- **S1-12 and S1-13** use the new logo in `assets/` and the WebSpider website's colours, in light and dark. The
  prototype's icon and its purple and cyan look aren't used.
- **S1-05** starts with the extraction defect: every later part depends on it, and a page that can't be read must be
  reported as an error, never as a page with no links.

## Bot checks

The tool is for testing sites the user owns or has permission to test. It has `--ignore-robots`, `--user-agent`,
`--header` and `--cookie`, and the user's own browser profile. It has no way around CAPTCHAs, bot detection or blocks,
and this sprint adds none. When a site blocks the checker, the report says "blocked", separately from "broken", and the
docs explain how to let it through on your own site (a firewall rule, or a secret header).

## Open questions

None of these holds up the sprint: the recommendation is used unless the owner says otherwise before that part starts.

| # | Part | Question | Recommendation |
|---|---|---|---|
| 1 | S1-02 | Run the tests on GitHub for every pull request? | Yes, on Windows and Linux. It's free for public repositories |
| 2 | S1-05 | By default the tool looks like ordinary desktop Chrome. Add its own name to that? | Yes: site owners can then recognise it and let it through. `--user-agent` still overrides it |
| 3 | S1-07 | What about links just past `--depth`? | Check that they work, but don't crawl them |

## Decisions

| Date | Decision |
|---|---|
| 2026-12-23 | The owner: chunks of at most 6,000 lines, self-contained and tested where possible. |
| 2026-12-23 | The owner: Opus rewrites the code, not just audits it. |
| 2026-12-23 | The owner: the logo is the WebSpider website's web between code brackets, inside a magnifying glass, with no text. |
| 2026-12-23 | The owner: every part goes through the `omp` code review. |
| 2026-12-23 | The owner: no `pi` reviews this sprint. The review-pi stage and the `pi fixes` pull requests are skipped, and merges don't wait for them. |
| 2026-12-23 | The owner: two builders in parallel. This replaces "one item at a time" and stacking in `docs/rules/backlog-run.md` for this sprint. |
| 2026-12-23 | The owner: for this sprint, Claude may push `backlog-sprint-1` and merge parts into it without asking each time, once `omp` has confirmed them and their checks pass. `main` stays the owner's call. |
| 2026-12-23 | The owner: run unattended. When in doubt, take the recommended option and record it in `SPRINT_1_DECISIONS.md` for review later. |
| 2026-12-24 | The owner: when the sprint is finished, merge it into `main` as version 1.0.0, not 0.3.0. That holds once every part is merged and the final test gate passes. The `v1.0` tag and a public GitHub release follow the merge. First the owner reviews `SPRINT_1_DECISIONS.md`: no merge before that. |
| 2026-12-24 | The owner: the prototype's dashboard looked better and more polished than S1-12's screens. S1-15 brings its look and layout back, always dark, with S1-12's features and the new logo, from a design that the owner approved. It is part of 1.0.0. This replaces the note that its purple and cyan aren't used. |

## Not in this sprint

New features, an installer or packaged `.exe`, resuming a stopped crawl, checking local files, and publishing to npm.

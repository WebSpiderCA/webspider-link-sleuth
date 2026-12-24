# Sprint 2 plan: Markdown, sitemaps and better checks

**Goal:** save a site's pages as Markdown, find pages that nothing links to, and make the checks more useful in a build.
Released as version 1.1.0.

**Starts when** sprint 1 is merged into `main` as version 1.0.0. Nothing here holds that up.

**Where it comes from:** the Markdown export is the owner's request. The rest are ideas from a review of [SiteOne
Crawler](https://github.com/janreges/siteone-crawler) (MIT licence). Ideas only: none of its code is copied.

## The parts

Sizes are estimates of added lines, tests included. Each part goes through `docs/rules/backlog-run.md` and
`docs/rules/code-reviews.md`, stays under 6,000 added lines, and starts with a spec in `docs/backlog/specs/`.

| Part | What it adds | Needs | Size |
|---|---|---|---|
| S2-01 | **Sitemaps:** find pages by reading the site's sitemaps | | 1,800 |
| S2-02 | **Markdown converter:** one page's HTML into clean Markdown | | 2,200 |
| S2-03 | **Scrolling:** load what appears only when a visitor scrolls | | 800 |
| S2-04 | **Compare with an earlier report:** fail a build only on new broken links | | 1,800 |
| S2-05 | **Markdown export:** a whole site, as one file or a file for each page | S2-02, S2-03 | 2,500 |
| S2-06 | **Page errors:** script errors and files that a page fails to load | S2-04 | 1,300 |
| S2-07 | **Locked-down copies:** a copy opened from the app can't reach anything else | | 600 |
| S2-08 | **Settings file and proxy** | | 1,700 |
| S2-09 | **Screenshots** of each page | S2-03 | 1,000 |
| S2-10 | **App screens** for all of these, and `docs/DESIGN.md` | all others | 3,000 |

## Order, with two builders

| Step | Builder A | Builder B |
|---|---|---|
| 1 | S2-01 Sitemaps | S2-02 Markdown converter |
| 2 | S2-04 Compare | S2-03 Scrolling |
| 3 | S2-06 Page errors | S2-05 Markdown export |
| 4 | S2-08 Settings file and proxy | S2-07 Locked-down copies, then S2-09 Screenshots |
| 5 | S2-10 App screens | |

- **Files that most parts touch:** the options, the help and the README's option tables. A part adds only its own rows
  there. The second of two parts to be ready takes in the first one's merge and reruns the test gate.
- **Each part updates `docs/README.md`** for its own options, as `scripts/docs.test.ts` requires. The app's names for
  them come with S2-10.

## What each part does

### S2-01 Sitemaps

- `--sitemap` also starts from the addresses in the site's sitemaps: those that `robots.txt` names, or else
  `/sitemap.xml`. `--sitemap <address>` names one. Works for `check`, `mirror` and the Markdown export.
- A start address that is itself a sitemap is read as one.
- Reads sitemap indexes and `.gz` files. Limits on size when unpacked, on depth and on the number of addresses, so that
  a small file can't fill the memory. Entities in the XML aren't followed.
- Addresses on other sites are left out, unless the options allow that site. `robots.txt` still applies.
- **New in the report:** pages in the sitemap that no page links to, and sitemap addresses that are broken, redirect or
  say "noindex".

### S2-02 Markdown converter

- One function: a page's HTML and address in, Markdown out. It touches no network and no disk.
- Headings, paragraphs, lists in lists, links, pictures, quotes, code with its language, tables, and line breaks. A
  table that Markdown can't show, such as one with merged cells, stays as HTML.
- **Only the page's content:** `<main>`, or else `<article>`, or else the body without menus, header, footer and hidden
  parts. `--whole-page` keeps everything.
- Text that looks like Markdown is escaped, so it reads as it did on the page. Scripts, and links that start with
  `javascript:`, never get in.

### S2-05 Markdown export

- A command of its own: `webspider markdown <address>`. It crawls as `mirror` does, with the same limits, filters and
  politeness.
- **A file for each page (the default):** folders as on the site, links between saved pages leading to the `.md` files,
  and an `index.md` that lists them all.
- **One file for the whole site (`--one-file`):** all pages in the site's order, with a table of contents, each with its
  title and address. Links between pages lead to the right place in the file. Blocks that repeat on nearly every page
  are left out. With several sites, one file for each.
- Each page starts with its title, address and the time it was saved.
- Pictures link to the live site. `--save-images` saves them beside the Markdown.
- The output folder follows the mirror's rules: empty or from an earlier export, and only files that the tool made and
  nobody edited are replaced.

### S2-03 Scrolling

- Every page that is longer than the window is scrolled to its end and back before it is read, for at most 5 seconds,
  within `--timeout`. `--no-scroll` turns it off.
- Endless pages stop at that limit. The report doesn't call them partial.
- Checks get slower. The part measures by how much on the fixture site, and its spec says so.

### S2-04 Compare with an earlier report

- `--compare <report.json>` marks each broken link as new or known, and lists what was repaired since.
- With `--fail-on-broken`, only new ones then give exit code 1. A report that can't be read is an error (code 2), never
  a silent pass.
- `--junit <file>` writes the results for GitLab, Jenkins and others. On GitHub Actions, `--annotations` shows broken
  links in the pull request.

### S2-06 Page errors

- The report lists, for each page: script errors, files that didn't load, and files that the browser refused, such as
  `http://` pictures on an `https://` page. Off by default: `--page-errors`.
- They don't count as broken links, and don't change the exit code.
- The same message on many pages is listed once, with its pages. Messages are cleaned of secrets as the log is.

### S2-07 Locked-down copies

- A copy opened from the app is sent with a security policy that allows only files from the copy itself. It narrows the
  known limit in decision 99 of `SPRINT_1_DECISIONS.md`.
- **What stops working:** parts that load from the live site, such as an embedded map or video. The app offers "Open
  with live parts" for a copy that needs them.
- The spec says plainly what a policy can't stop, such as a script that sends the visitor to another address.

### S2-08 Settings file and proxy

- `--config <file>`: a JSON file with the same names as the options. The command line wins over it. It is read only when
  it is named: a file that happens to be in the folder never changes a run.
- Headers, cookies and passwords aren't allowed in it. It can name a `--header-file` or `--cookie-file`.
- `--proxy <address>` for the browser and for the tool's own requests. A proxy's password comes from an environment
  variable, never from the command line.

### S2-09 Screenshots

- `--screenshots` saves a picture of each page, as wide as a desktop window. `--screenshot-width <n>` takes another
  width, such as a phone's. The HTML report links to them.
- A limit on height, so an endless page can't fill the disk.

### S2-10 App screens

- "Save as Markdown" beside "Check links" and "Save a copy", with the choice "A file for each page" or "One file for the
  whole site".
- Settings for sitemaps, scrolling, page errors, screenshots and the proxy. Comparing with an earlier check in the list.
- A button that clears the kept logins (decision 88 of `SPRINT_1_DECISIONS.md`).
- Brings `docs/DESIGN.md` up to date with the sprint.

## Open questions

The recommendation is used unless the owner says otherwise before that part starts.

| # | Part | Question | Recommendation |
|---|---|---|---|
| 1 | Sprint | How is it run? Sprint 1's permissions (merging into the sprint branch, running unattended, two builders, no `pi` reviews) were for that sprint only | The same as sprint 1 |
| 2 | S2-05 | Is Markdown a command of its own, or an option of `mirror`? | A command: many of a mirror's options make no sense for it |
| 3 | S2-05 | One file, or a file for each page, when nothing is said? | A file for each page: links between them work, and a large site doesn't become one huge file |
| 4 | S2-02 | Write the converter ourselves, or use the package `turndown`? | Ourselves: `parse5` already reads the HTML, the output has to be safe, and it saves a dependency |
| 5 | S2-01 | Read sitemaps without being asked? | Not yet: it changes how long a check takes and what it finds. Look at it again after 1.1 |
| 6 | S2-03 | Scroll without being asked? | Yes: a check that misses links without a word is worse than a slower one |

## Not in this sprint

- **From SiteOne Crawler, on purpose:** quality scores, AI reports, sending reports by mail, putting reports online,
  load testing, and turning off Chrome's sandbox. They would make it another kind of tool, or a less safe one.
- **Still waiting from sprint 1:** an installer or packaged `.exe`, resuming a stopped crawl, checking local files, and
  publishing to npm.

## Decisions

| Date | Decision |
|---|---|
| 2026-12-24 | The owner: plan the features from the review of SiteOne Crawler for sprint 2, and add saving a site's pages as Markdown, as one file or several for each site. |

# S1-06: Reports

Turns what a finished link check found into its report: five files in one folder. Used by S1-07, which fills the report
in, and by S1-08, S1-11 and S1-12, which read it. Nothing here opens a connection or reads the clock.

## Kept from the prototype

- The files: `report.html`, `report.json`, `sitemap.xml`, `urls.csv` and `broken.txt`.
- The JSON's field names, except those under "Changed in the JSON".
- The HTML report is one file that works offline, in light and dark: counts; broken links with where they were found and
  their link text; redirects; broken anchors; mail links; all addresses with a search, a status filter and sorting; the
  site's pages as a tree; the settings.
- The CSV's first nine columns, and `broken.txt`'s tabs: address, code, problem, where it was found.

## Design

| File | What |
|---|---|
| `src/types/report.ts` | The types callers share |
| `src/lib/checkReport.ts` | `buildCheckReport(findings)` counts, sorts and cleans; `getPartialReasons(report)`; `describeUrl(record)`; `getAnchorAddress(anchor)`; `isCheckReport(value)`. Imports nothing from Node, so the app's screens can use it |
| `src/lib/reportJson.ts` | `renderJson(value)`: any object as JSON, in pieces |
| `src/lib/reportText.ts` | `renderUrlsCsv(report)` and `renderBrokenList(report)` |
| `src/lib/sitemap.ts` | `isSitemapUrl(record)`, and `renderSitemaps(…)`: one file or several |
| `src/lib/reportData.ts` | `buildReportData(report)`: what the HTML report's script gets |
| `src/lib/reportHtml.ts`, `reportStyles.ts` | `renderHtmlReport(report)`, and its styles |
| `src/lib/reportScript.ts`, `reportTree.ts` | The functions that run inside the HTML report: lists, and the tree |
| `src/lib/safeFile.ts` | `writeFiles(files)` and `checkFileWritable(path)`: never a half-written file. S1-10 can use both |
| `src/lib/reportWriter.ts` | `checkReportFolder(dir)` and `writeCheckReport(dir, report)` |

`S1-07 → CheckFindings → buildCheckReport → CheckReport → writeCheckReport`. The counts and the lists come from the same
records, so they can't disagree.

**Everything is made in pieces.** JavaScript can't hold a text over about 500 million characters: the prototype lost
the whole report of a large crawl to that.

## The report's data

`CheckFindings` is what S1-07 gives. `CheckReport` is `report.json`.

| `CheckFindings` | Meaning |
|---|---|
| `startUrls` | The start addresses |
| `startedAt`, `finishedAt` | ISO 8601 times in UTC, as `Date.toISOString()` writes them |
| `durationMs` | How long the check took |
| `options` | The settings that change what is checked, picked one by one (below) |
| `urls` | One `CheckedUrl` for each address found, in any order: a `UrlRecord` without `brokenAnchors` |
| `brokenAnchors` | Links to a part of a page that isn't there, each once: `from`, `to` (without fragment), `fragment` (decoded, without `#`), `text` |
| `invalidLinks` | Links whose address can't be read: `raw`, `from`, `text`. The first ones when there are many |
| `invalidLinkCount` | How many there were in all |
| `ignoredSchemes` | Links that can't be checked, counted by scheme: `{ "tel:": 3 }` |
| `truncated` | Addresses were left out because `--max-urls` was reached |
| `stopReason` | `null` when the check ran to its end; `"cancelled"`; or `"failed"`, such as when the browser stopped |
| `stopError` | What went wrong when it failed, else `null` |

| `UrlRecord` | Meaning |
|---|---|
| `url` | The address, as `getUrlKey` gives it. Mail links: the whole `mailto:` address |
| `status` | Below |
| `kind` | `page` or `asset` (a file) on this site, `external` (anything elsewhere), or `mailto`. A page in a frame is a `page` |
| `httpStatus` | Of the last answer, or `null` when there was none |
| `contentType` | In lower case without parameters, or `""` |
| `title` | The page's title, or `""` |
| `depth` | Clicks from a start address, or `null` |
| `finalUrl` | Where redirects led, or `null` without one |
| `redirects` | `{ url, status }` for each step before `finalUrl`, this address first |
| `error` | Why it is broken or blocked, or why `robots.txt` couldn't be read. Else `null` |
| `reason` | Why it was skipped (below). Else `null` |
| `method` | `browser`, `request` or `mailto`, or `null` when it wasn't checked |
| `durationMs`, `size` | Time to answer, and `Content-Length`, or `null` |
| `crawl` | Whether the page's own links were read (below) |
| `crawlError` | Why they weren't, or which frame couldn't be read. Else `null` |
| `noindex` | The page asks search engines to leave it out |
| `canonicalUrl` | The address the page calls its main one, or `null` |
| `referrers` | Where it was found: `from`, `text`, `tag`. The first ones only |
| `referrerCount` | How many places in all |
| `brokenAnchors` | How many of `brokenAnchors` lead to this page. Counted here |
| `mx` | The mail servers found, on mail links only |

| `status` | Meaning |
|---|---|
| `ok` | It answered |
| `redirect` | It leads elsewhere, and that works. Where it leads has a record of its own |
| `broken` | It doesn't work, or its redirects end at something broken |
| `blocked` | The site turned the checker away, so nobody knows whether it works. Never counted as broken |
| `skipped` | Not requested, on purpose. `reason` says why |
| `unchecked` | The check stopped before its turn |

| `reason` | Meaning |
|---|---|
| `robots.txt` | A rule there doesn't allow it |
| `robots-unreachable` | `robots.txt` answered with a server error, so nothing may be crawled. `error` has the details |
| `excluded` | `--include` or `--exclude` |
| `external` | Another site, with `--no-external` |

| `crawl` | Meaning |
|---|---|
| `done` | All its links were read |
| `partial` | Some frames on it couldn't be read |
| `failed` | The page answered, but its links couldn't be read: they are missing from the report. The link to it isn't broken, so its `status` stays `ok` |
| `past-depth` | Past `--depth`: checked, but its links weren't read |
| `null` | Not a page to read: a file, another site, a redirect, or not checked |

`CheckReport` adds `tool`, `version`, `mode`, `summary`, and the lists `broken`, `blocked`, `redirects`, `mailto` (each
the full records again, as before) and `sitemap` (`url`, `title`, `depth`).

`summary` has a count for each status (`redirect` for `redirects`), and `total`, `mailto`, `pagesCrawled` (`done` and
`partial`), `pagesUnread` (`failed` and `partial`), `pagesPastDepth`, `assetsChecked`, `externalChecked`,
`brokenAnchors`, `invalidLinks`, `ignoredSchemes`, `truncated`, `stopReason` and `isPartial`.

**Partial** (`isPartial`, with the reasons from `getPartialReasons`): the check stopped early, `--max-urls` was reached,
addresses are `unchecked`, a page's links couldn't all be read (`pagesUnread`), or a page of the site wasn't opened
because the site blocked the checker or its `robots.txt` couldn't be read. What the user chose to leave out doesn't
count, nor do broken pages or blocked links to other sites.

**Order:** by status (broken, blocked, unchecked, redirect, skipped, ok), then by address, character by character. The
prototype used the computer's language, so two computers gave different files.

**Settings** (`options`): the prototype's sixteen, and `ignoreHttpsErrors` and `waitMs`, which change results too.
Header and cookie values, the user agent (some sites use it as a password) and the profile folder aren't there.

### Changed in the JSON

| Change | Why |
|---|---|
| `key` is gone | Always the same as `url` |
| `baseUrl` is gone | A detail of the crawl that nothing read |
| Status `pending` is gone, `blocked` and `unchecked` are new | A stopped crawl reported what it hadn't reached as broken |
| Kind `frame` is gone | Never used: pages in frames were already `page` |
| `method: "skipped"` is `null` | It repeated the status |
| One record a line instead of one field a line | A third smaller, and easy to search |

## Safety

- **`buildCheckReport` cleans everything once, for every format:** user names and passwords leave every address; titles,
  link texts and errors become one line; errors and settings go through the redaction; long titles are cut. Whole
  addresses stay, query strings included.
- **HTML:** the lists are data in a `<script type="application/json">` (`toScriptJson`), and the report's script puts
  them on the page as text only. The rest goes through `escapeHtml`.
- **Its Content-Security-Policy** allows the report's own script and styles, by their hashes, and nothing else: no
  requests, no other scripts, no forms, no `innerHTML`.
- **Clickable:** what `getSafeHref` allows (`http`, `https`, `mailto`). Links open in a new tab, and don't tell the site
  where they came from.
- **CSV:** `escapeCsvField`, and at most 32,000 characters in a cell. Excel holds 32,767, and moves the rest to other
  cells.

## The HTML report

- The page holds 50 rows of a list at a time, so 50,000 links make a page of a few thousand elements. Search, filter and
  sorting work on the data. Folders in the tree are filled when they are opened.
- Where a link was found is shown for the first 10 places, and the rest as a number.
- On a phone each row becomes a card. Sorting is a row of buttons there.
- Everything is a link, a button or a field, in reading order, and a change is announced to screen readers. Colour is
  never the only sign.
- Without JavaScript, the counts show, and a note names the other files.
- **The script** is written in TypeScript as functions that use nothing outside themselves, and sent as text. So it is
  checked like other code, and needs no build step of its own. `reportScript.ts` and `reportTree.ts` have no unit tests:
  `test/e2e/report.test.ts` runs them in Chrome. Tried by hand from an esbuild bundle too, plain and minified.
- **Measured** with 50,000 links: about 3,000 elements, a quarter of a second to open, and under 0.2 seconds for a
  search or a sort. A check whose `report.json` was 600 MB was written in 3 seconds.

## The sitemap

A page is in it when it is on this site, answered 200 at that very address, is HTML, doesn't ask to be left out
(`noindex`), and doesn't name another address as its main one (`canonicalUrl`). sitemaps.org's limits: addresses under
2,048 characters; at most 50,000 addresses and 50 MB a file.

- **Past the limit,** `sitemap.xml` is an index of `sitemap-1.xml`, `sitemap-2.xml` and so on. An index needs whole
  addresses: it says they are at the top of the site (`https://example.com/sitemap-1.xml`).
- **One host a file:** sitemaps.org doesn't let a file name pages of another host or scheme. `sitemap.xml` is for the
  first start address's site; other sites get their own, such as `sitemap-docs.example.com.xml`. A name that is already
  taken gets a number behind it.
- One made from a partial check says so in a comment.

## Writing

- Each file is written under a temporary name beside its own, then renamed. Renaming starts when every file is written.
- **A failure stops only its own file:** hours of crawling shouldn't be lost because `urls.csv` is open in Excel. The
  others are saved, the old one stays as it was, and then `writeCheckReport` throws an error naming each failed file.
- On Windows a virus scanner can hold a new file for a moment, so a refused rename is tried again for about a second.
- `checkReportFolder` finds most problems before the crawl: no folder, no permission, a file open in another program.
- `sitemap-*.xml` files of an earlier check stay; nothing in the user's folder is deleted.

## What the callers must do

- **S1-07:** call `checkReportFolder` before the crawl, then `buildCheckReport`, then `writeCheckReport`, also when the
  crawl was cancelled or failed.
- **S1-07:** give every address found a record, or set `truncated`. What wasn't reached is `unchecked`, never `broken`.
- **S1-07:** `error`, `crawlError` and `stopError` come from `getErrorMessage`, or are short texts of our own such as
  `HTTP 404`. `browser` in the settings is a name, never a program's path.
- **S1-07:** keep the first 25 or so `referrers` of an address, and count all in `referrerCount`.
- **S1-07:** `noindex` is a `noindex` or `none` in the `X-Robots-Tag` header or in `<meta name="robots">`.
  `canonicalUrl` comes from `<link rel="canonical">`, resolved, as `getUrlKey` gives it. **S1-05's `extractPage` returns
  neither yet.** Without them, use `false` and `null`: the page is then in the sitemap.
- **S1-08:** `--fail-on-broken` should count `broken`, `brokenAnchors`, `invalidLinks` and `pagesUnread`, not `blocked`.
  Show `getPartialReasons`. An error from `writeCheckReport` means a file is missing: exit with 1.
- **S1-08:** the bundle mustn't use `keepNames`, and needs a test that opens the report it writes in Chrome.
- **S1-11, S1-12:** check a `report.json` with `isCheckReport`; one of version 0.2.0 doesn't pass. It can be over 100
  MB, and past about 500 MB `JSON.parse` can't take it: show `report.html` then. Use `describeUrl` for a record's
  problem, and `getSafeHref` for links.
- **S1-11:** serve `report.html` as it is. It needs no request but its own.

## Defects in the prototype

**Run** = reproduced; **Read** = seen in the code. Each has a test here.

| Defect | How |
|---|---|
| A large crawl loses its report: `Invalid string length`, from 50,000 addresses with long referrers | Run |
| One page with a very deep path loses it too: the tree overflows the stack | Run |
| 50,000 links make a page of 650,000 elements: 11 seconds to open, almost a second for each letter of a search | Run |
| The tree loses pages: of `/list?p=1` and `/list?p=2` only the last stays, and of two sites only one home page | Run |
| A broken mail address counts as broken, but the list says "No broken links found" | Run |
| Links with an invalid address are counted, but no report but the JSON shows them | Run |
| The start address's user name and password are in the HTML and the JSON | Run |
| Pages of several hosts share one sitemap; no limits; one address over 2,048 characters makes it invalid | Run |
| `broken.txt` has an empty line when nothing is broken | Run |
| `urls.csv` has no byte order mark, so Excel garbles accents | Run |
| The number of referrers stops at 25 without saying so | Read |
| A report file can be left half written, and an old one lost with it. The error stops the other files | Read |
| A stopped crawl reports what it didn't reach as broken, with nothing saying that the report is partial | Read |
| Sorting depends on the computer's language | Read |
| A broken anchor with a `%` in its name gets a link that leads elsewhere | Read |
| Sorting by keyboard is impossible: the headings aren't buttons | Read |

## S1-06 review (PR #6)

One run, no ROGUE line, every command allowed.

| Finding | Outcome |
|---|---|
| 1. A check with unread pages isn't called partial, so the sitemap doesn't say that pages may be missing | Fixed. The same for pages of the site that weren't opened: blocked, or an unreachable `robots.txt` |
| 2. A part of a split sitemap can have the name of another site's file, and one of the two is lost | Fixed: every file's name is checked against all the others, whichever site comes first. `writeFiles` still doesn't look for the same path twice: no caller can give it one now |
| 3. A page whose address isn't a web address is in the JSON's sitemap, and breaks the HTML report's folders | Fixed in `isSitemapUrl`, which both use, so the folders need no check of their own |
| 4. The folders of a very deep page aren't tested in Chrome | Test added, with 1,000 folders: a longer address isn't in the sitemap, so it never reaches the folders |
| 5. A long address can be cut in the middle of a character | Fixed |
| 6. Import order, comments on constants, JSDoc on `showMore`, `!` in two tests | Fixed, and the import order in `test/e2e/report.test.ts` too |

Fix check 1 (no ROGUE line, every command allowed): confirmed. No defect left.

Leftover nits (fix check 1):
- `src/lib/sitemap.ts`, the JSDoc of `getSiteName` and `takeName`: "Another site can have the same" should end with
  "name", and "ends like the number of another site's part" reads badly.
- `test/e2e/report.test.ts`, "opens a page as deep as an address in the sitemap can be": 1,000 folders is a little under
  the most that fit in 2,047 characters (1,014, or 2,029 with empty names). Finding 4 above says the same. The limit on
  the address is what keeps the folders from growing too deep: at these depths a recursive version would work too.

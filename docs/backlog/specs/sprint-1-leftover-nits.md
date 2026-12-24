# Sprint 1: leftover nits sweep

The first close task (`docs/rules/sprint-close.md`): tests that sometimes fail, a secret that travels, a check that read
nothing, and the nits that the reviews left. S1-14 was still in review when this was written; its nits come at the end.

## Tests that sometimes fail

They failed on GitHub's Windows computers only: four cores, three test files at once, up to five Chromes in one of them.
"Two cores" below means tried here with the test program and its Chromes held to two cores.

### 1. "keeps to the site's crawl delay": a defect

- **Seen:** gaps of 575, 582 and 598 ms between two requests, with a delay of 700 ms.
- **Not the cause:** `SiteDelay` never let a request go early. In over 100 crawls on one and two cores the shortest time
  between two turns was 700.0 ms. Its clock is monotonic, and it looks at it again after each timer.
- **The cause:** a page's turn counted from when Chrome was told to open it. Chrome asks the site later: mostly 10 ms,
  on a busy computer 60 to 150 ms, and over a second for its first page. The next request, by Node, leaves at once. So
  the site saw less time between the two than it asks for: 637 ms in one of 32 crawls here.
- **Fixed in the tool:** the delay counts again from when Chrome asks for the page (`SiteDelay.noteStart`, called by
  `PageVisitor`). Unit tests for both.
- **Known limit:** Chrome says that it asks a moment before the request leaves, so a very busy computer can still make a
  gap a little shorter (666 ms on one core), and a page that takes longer than the whole delay to be asked for doesn't
  hold back the next request. The test still allows 100 ms.

### 2. "sends the user's headers, cookies and name with every request": a defect

- **Seen:** one request with the cookie, without `X-Key`, and with 16 headers.
- **Which one:** Chrome's own request for `/favicon.ico`. With these settings it has 16 headers; a page has 17 without
  the user's, and Node's requests have 7. Playwright stops the icon's request when it comes while the page is open.
- **The cause:** a request waits in Chrome until the program has added the headers. When the page closes meanwhile,
  Chrome lets it go as it is. On two cores 68 of 480 pages that closed soon after they loaded sent an icon request like
  that.
- **Not only the icon:** a page that keeps asking for things lost the header in 41 of 10,500 requests of a whole check
  on two cores. `--block-media` was passed over in the same way. Nobody reads those answers, but a site that lets in
  only who sends the header sees somebody without it.
- **Fixed in the tool:** a page that sends headers or blocks media stops its scripts and its loading before it is closed
  (`stopRequests`): 0 of 12,600 in the same check. It takes about 5 ms. The end-to-end test fails without it.
- **Known limit:** Chrome asks for the icon at a moment of its own, so that one request can still go without the header.
  The test leaves it out, and names the path when another one fails.

### 3. "tells links that work, are broken, and are blocked apart": the test

- **Seen:** the start page with `status: "ok"` and `crawl: "failed"`.
- **The tool was right.** That is what a page gives that answers, but doesn't open in Chrome within `--timeout`: the
  link works, the page couldn't be read, and the report says that it is partial. A page made slow on purpose gives the
  same record, with "Timeout exceeded". No working link was called broken.
- **The cause:** the test had a timeout of 8 seconds instead of 30, for one address that never answers HEAD. That wait
  ends after 10 seconds anyway. It has the usual timeout now, and takes 2 seconds longer.

### 4. "reads the whole page that comes when the time is already up": a timer

- **Seen:** `isComplete: true` instead of `false`. The page was read whole, so nothing was missing.
- **The cause:** a timer can end up to 1 ms early, because Node drops the fraction of a wait. The page's time was then
  "not up yet" by 0.1 to 1 ms, and it got another round. It happened in 4 of 80 loads here.
- **Fixed in the tool:** the last 2 ms count as up (`TIMER_ERROR_MS`). 400 of 400 loads gave the same result after that.

### 5. "works from disk in Chrome with the network off": a defect in what is said, and the load

- **Seen** in this pull request's own run: a finished mirror with 1 page and nothing else, instead of 4 pages and 8
  files.
- **The cause:** Chrome needed more than 20 seconds for its first page. The page was then saved as the site sent it, as
  planned (S1-10), but what it uses and links to wasn't looked for. A page made slow on purpose gives the same
  `mirror.json`.
- **What was wrong in the tool:** only a note in `mirror.json` said so. The summary said that the mirror was done. Now a
  warning says that files and pages may be missing, with the reason, in the terminal and in the app's log.
- **Left for the owner:** whether such a mirror should also count as unfinished, or take the links from the site's own
  HTML. Both change what S1-10 decided.
- **In the test:** 30 seconds, the program's own time limit, instead of 20.

### How many test files at once

Measured with the 19 files of end-to-end tests, held to four cores, as on GitHub:

| Files at once | Time | Each file, compared with running alone |
|---|---|---|
| 3 (Vitest's own choice there) | 161 and 141 s | A fifth to a third slower |
| 2 | 185 and 185 s | Nearly the same |
| 1 | 356 s | |

All five runs passed here, so this shows how much the files hold each other up, not how often one fails. On GitHub, a
page took more than 20 seconds with three at once. So it is half the processors now (`maxWorkers` in
`vitest.config.ts`): two on GitHub, and as many as there is work for on a larger computer.

## A secret that travels

`--header` values were sent on to another site when Chrome followed a redirect there. Tried with 127.0.0.1 as the user's
site and `localhost` as another one, and both `X-Pass` and `Authorization`:

| Case | Before | Now |
|---|---|---|
| A page, style sheet, script, picture, frame or `fetch` of the user's site that redirects to another site | **Sent to the other site** | Not sent |
| Another site that redirects to the user's site | Not sent | Sent |
| A redirect within the user's site | Sent | Sent |
| Requests by Node (files, links, `robots.txt`) with a redirect to another site | Not sent: each step gets its own headers | The same |
| What another site's frame asks of the user's site | Sent, and on to where a redirect leads | Not sent |
| Cookies and the login | Not sent: Chrome keeps them to their site | The same |

**The cause:** Playwright repeats the headers that `route.continue` sets on every step of a redirect, without asking
again.

**The fix:** `addOwnHeaders` adds them itself, with a DevTools session of its own for each page (`session.newPage()`).
There each step of a redirect is a request that is looked at. Playwright's look at each request stays as it was, so
pages load as before: without the cache, and without media with `--block-media`. Decision 23 names the old limit; it is
gone.

**Known limit:** a frame of another site runs apart from the page, so what it asks of the user's site goes without the
headers. The alternative was to let them travel on from there. Windows that a page opens are closed at once, as before,
and what they ask goes without the headers too.

## A check that read no page

A check that could read no page ends with 3 now, whatever the reason (decision 113). Before, a site that refused
everything gave 0.

| | `check` | With `--fail-on-broken` |
|---|---|---|
| Cancelled | 130 | 130 |
| The start address is broken, doesn't answer or gives 500 | 3 | 1, as before |
| Everything is blocked (403), or the start address leads to another site | 3 | 3 |
| The start page answers, but doesn't open in Chrome | 3 | 1, as before |
| The start address is a file that works, such as a PDF | 0 | 0 |
| Several start addresses, and one could be read | 0 | 0, or 1 |

- **The report is the same.** The summary has one line more: "No page could be read, so the site's links weren't
  checked."
- **A file as the start address** isn't a failure. The code calls it a file that works (`kind: "asset"`, `status:
  "ok"`), not a page that couldn't be read, and it has no links to check.
- **The app's page** is rebuilt in S1-15. It should show "No page could be checked.", as a warning and never as a good
  result, when `pagesCrawled` and `assetsChecked` in the result's summary are both 0 and nothing needs repair. The
  server sends all it needs. The old page called such a check "No broken links found" when the start address led to
  another site, or didn't open in Chrome; that was corrected here before S1-15 began (`getCheckVerdict` in
  `src/app/jobTexts.ts`).

## The help's example

`--exclude /calendar/` did nothing in Git Bash on Windows, which makes a Windows path of an argument that starts with a
slash. The example is `--exclude "*/calendar/*"` now. No other example starts with a slash, and a test keeps it so.

## The nits

Each was checked against the code first. "Stays" says why.

| Part | PR | Fix check | Nit | Outcome |
|---|---|---|---|---|
| S1-01 | #2 | 1 | `omp_watch.ps1`: file names in the `diff --git` and `+++` lines of an edit aren't checked | Stays: the reviewer's edit tool doesn't take those forms |
| S1-01 | #2 | 1 | `omp_watch.ps1`, `Start-Omp`: an error before the process starts isn't a failed start | Stays: the error is printed. A change there needs the script's own long tests, and reviews were running |
| S1-01 | #2 | 1 | `review_watch.psm1`, `Stop-Tree`: the process is stopped by id a moment after it was checked | Stays: Windows would have to give the id to another program within that moment |
| S1-01 | #2 | 1 | `run-test.ps1`, O3 starts its reviews one after the other | Stays: it tests the limit, which holds in both cases |
| S1-01 | #2 | 2 | `omp_watch.ps1`, `Last-Stop` reads only the newest session file | On purpose |
| S1-01 | #2 | 2 | `review_watch.psm1`, `Escalate`: a failed run with an alarm is run again | On purpose (decision 8) |
| S1-01 | #2 | 2 | `omp_watch.ps1`, `Finish-Run`: a cut-off run without a readable session counts as done | Stays: a note shows it, and guessing would fail good runs |
| S1-01 | #2 | 2 | `omp_watch.ps1`: a quoted `grep` pattern after a long option is taken for a path | Stays: a false alarm at worst, and each is looked at |
| S1-03 | #4 | 1 | `redact.ts`: `password=two words` keeps `words` | On purpose (decision 21) |
| S1-03 | #4 | 1 | `errors.ts`: a call log after a terminal code that isn't a colour stays | Stays: Playwright puts only a colour there |
| S1-03 | #4 | 1 | `redact.ts`: the known limit names only tokens in lower case | Fixed in the spec |
| S1-03 | #4 | 1 | `escape.ts`: a form feed, vertical tab or no-break space before a formula isn't looked past | Fixed, with a test |
| S1-04 | #3 | 1 | `siteDelay.ts`: `setCrawlDelay` takes `Infinity` and `NaN` | Stays: the parser never gives one, so a check would never run |
| S1-05 | #5 | 1 | `pageLoader.ts`: whether the time is up is looked at before `--wait` | Stays: `--wait` isn't part of the time, and a page that comes during it gets its own (decision 46) |
| S1-05 | #5 | 2 | `pageLoader.ts`: "too busy" for a page whose HTML didn't all come | Fixed: the message says both |
| S1-06 | #6 | 1 | `sitemap.ts`: two comments read badly | Fixed |
| S1-06 | #6 | 1 | `report.test.ts`: 1,000 folders isn't the most that fit | Fixed: 1,014 |
| S1-07a | #8 | 1 | `redirectCookies.ts`: deleting a cookie takes along another of the same name | Stays: Chrome gives the cookies without their paths, so they can't be told apart. It needs two of one name, on the way through a redirect |
| S1-07a | #8 | Review, 7g | `pageLoader.test.ts`: a test with waits of 700 and 900 ms | Fixed: more room on both sides |
| S1-07b | #9 | 1 | `crawlPlan.ts`: several links to a style sheet each queue a check | Stays: only the first makes a request, and that code took four fix checks |
| S1-07b | #9 | 4 | `siteChecker.ts`: "skipped" twice for one address | Fixed, with a test |
| S1-07b | #9 | 4 | `check.test.ts`: the spy stays when the crawl throws | Fixed, for both tests that have one |
| S1-09 | #7 | 1 | `htmlRewriter.ts`: a `<link>` inside SVG is handled as in HTML | Stays: browsers ignore such a tag |
| S1-09 | #7 | 1 | `mirrorLinks.test.ts`: a page stays open when the test fails | Fixed |
| S1-09 | #7 | 2 | `htmlRewriter.ts`: the `=` of a second `crossorigin` stays | Stays: valid, and browsers ignore it |
| S1-10 | #10 | 1 | `mirrorPlan.ts`: a page that waits keeps its turn when a shorter way is found | Stays: only the order differs, and its depth is right |
| S1-10 | #10 | 2 | `mirrorProcessor.ts`: a disk error isn't logged when `mirror.json` can't be written either | Fixed, with a test |
| S1-10 | #10 | 3 | `mirrorPlan.ts`: no second event when a file turns out to be a page | Stays: the event only counts, and `mirror.json` is right |
| S1-10 | #10 | 3 | `mirror.test.ts`: `redirectedFrom` isn't checked for a page sent as a download | Fixed. It was right |
| S1-11a | #12 | 1 | `outputPlaces.ts` and its spec: what of the user's files stays | Fixed |
| S1-11a | #12 | 1 | `outputPlaces.ts`: a name with too many bytes gets the message about 100 letters | Fixed, with a test |
| S1-11a | #12 | 1 | `outputPlaces.test.ts`: skipped by system, not by what the disk does | Fixed: it asks the disk |
| S1-11a | #12 | 1 | `outputPlaces.ts`: three functions without `@param` and `@return` | Fixed |
| S1-12 | #13 | 1 | `startView.ts`: a field called `toString` breaks the message | Moved to S1-15. The old screens have the fix: a `Map` |
| S1-12 | #13 | 1 | `jobList.ts`: a row's time is formatted at each drawing | Moved to S1-15. It takes a thousandth of a millisecond |
| S1-12 | #13 | 1 | `appStates.test.ts`: the summary has no blocked files | Moved to S1-15. The old screens' test has the fix |
| S1-12 | #13 | 1 | No test of "In place of the earlier report", and of rows for files not saved or left out | Moved to S1-15. The old screens have the tests |
| S1-13 | #15 | 2 | `processes.ts`: a list of programs that takes 15 to 30 seconds each time fails a test | Fixed: 40 seconds for each list, and 90 in all |
| S1-13 | #15 | 2 | `gui.test.ts` and `programEnd.test.ts` could use `waitForNoProcesses` | Fixed |
| S1-13 | #15 | 2 | `desktop.test.ts`: the waits can add up to the test's time limit | Fixed: 180 seconds |

# Design

How WebSpider Link Sleuth works, and why it is built this way. For someone who is about to change the code. What the
tool does for its users is in the [README](README.md), and how to write code for it in [AGENTS.md](../AGENTS.md).

Each part has a spec in [backlog/specs](backlog/specs), with its rules, limits and measurements. This document shows how
the parts fit together, and links to the spec where the details are.

## The parts

```text
 src/index.ts               webspider gui          electron/main.ts
 check, mirror              src/index.ts           npm run gui
      │                          │                      │
      │                          └──────────┬───────────┘
      │                                     │
      │                               startAppServer ◄──── the page, src/app/
      │                                     │              (requests and events)
      │                                 JobManager
      │                                     │
      └──────────────────┬──────────────────┘
                         │
          CheckProcessor │ MirrorProcessor
                         │
         SiteChecker ────┴──── SiteMirror
                         │
                    startCrawl
          ┌──────────────┼───────────────┐
     PageVisitor     SiteClient     RobotsChecker, SiteDelay
     opens pages     asks for the   whether, and when
     in Chrome       rest itself
```

| Part | Main files | Spec |
|---|---|---|
| Addresses, text, CSS links, secrets | `url.ts`, `urlFilter.ts`, `css.ts`, `escape.ts`, `redact.ts` | [S1-03](backlog/specs/S1-03-helpers.md) |
| Crawl control | `robotsParser.ts`, `robotsChecker.ts`, `siteDelay.ts`, `workQueue.ts` | [S1-04](backlog/specs/S1-04-crawl-control.md) |
| The browser | `browserFinder.ts`, `browserClient.ts`, `pagePool.ts`, `pageLoader.ts`, `pageExtractor.ts` | [S1-05](backlog/specs/S1-05-browser.md) |
| Reports | `checkReport.ts`, `reportWriter.ts` and the `report…` files, `sitemap.ts` | [S1-06](backlog/specs/S1-06-reports.md) |
| The crawl, and the link check | `crawlSession.ts`, `siteClient.ts`, `pageVisitor.ts`, `siteChecker.ts`, `checkProcessor.ts` | [S1-07](backlog/specs/S1-07-link-checker.md) |
| Command line and build | `index.ts`, `commandFlags.ts`, `runOptions.ts`, `scripts/bundles.ts` | [S1-08](backlog/specs/S1-08-command-line.md) |
| Names and links of a mirror | `localPaths.ts`, `htmlRewriter.ts`, `cssRewriter.ts`, `charset.ts` | [S1-09](backlog/specs/S1-09-mirror-links.md) |
| The mirror | `siteMirror.ts`, `mirrorFinisher.ts`, `mirrorFolder.ts`, `mirrorProcessor.ts` | [S1-10](backlog/specs/S1-10-site-mirror.md) |
| The app's server | `appServer.ts`, `appApi.ts`, `jobManager.ts`, `contentServer.ts` | [S1-11](backlog/specs/S1-11-app-server.md) |
| The app's page | `src/app/` | [S1-12](backlog/specs/S1-12-app-screens.md) |
| The desktop window | `electron/`, `scripts/gui.ts` | `backlog/specs/S1-13-desktop-window.md` |

Rules that hold everywhere:

- **Settings have one way in.** `runOptions.ts` turns what somebody typed, or what the app's page sent, into settings.
  It checks all of them before anything starts, and refuses a name it doesn't know. The defaults and limits are in
  `optionLimits.ts`.
- **One table for the options.** `commandFlags.ts` has every option. The reader and the help both work from it, and a
  test compares the README with the help.
- **One `AbortSignal` cancels a crawl.** Every wait and request listens to it. What was found by then is still written.
- **A failure is never an empty success.** A page that can't be read is reported as that, not as a page without links.

## A check from start to end

`webspider check https://example.com/`:

1. **`src/index.ts`** reads the command line (`parseCmdArgs`), then `getRunCfg` checks every setting and finds the
   browser. A mistake ends the program here, with exit code 2, and a missing browser with 3.
2. **`CheckProcessor`** makes the report's folder and checks that it can write there. That comes first, so that a full
   disk isn't noticed after an hour of crawling.
3. **`startCrawl`** starts the browser and makes what the requests need: cookies, headers, a login, `robots.txt`,
   delays.
4. **`SiteChecker`** opens the pages level by level: first the start address, then all pages one click away, and so on.
   So a page's depth is its real distance, and `--depth` cuts at the same place every time.
   - For each page: ask `robots.txt`, wait for the site's delay, open it in a new tab, and read its links
     (`extractPage`).
   - Pages of the site go into the next level. Files, and addresses on other sites, go into a second queue. They are
     asked for without the browser: `HEAD`, and `GET` when that gives an error. Nothing is downloaded, except style
     sheets, for the addresses in them.
   - What is found is filed in `LinkRecords`: one record for each address, with the pages that link to it.
5. **When both queues are empty,** `AnchorChecker` compares the links to a part of a page with what the pages have.
6. **`buildCheckReport`** counts, sorts and cleans. **`writeCheckReport`** writes the five files, each under a temporary
   name first.
7. **`getCheckSummary`** makes the text at the end, and the exit code.

Ctrl+C aborts the signal. Steps 6 and 7 still run, and what wasn't reached is "not checked".

## A mirror from start to end

`webspider mirror https://example.com/` begins as a check does. Then:

1. **`openMirrorFolder`** refuses a folder with files that aren't ours, and one that another mirror is writing in.
2. **`SiteMirror`** crawls level by level, and saves everything under temporary names in `.webspider-mirror`:
   - A page is saved as Chrome shows it, after its scripts have run.
   - Pictures and fonts come from Chrome when it surely has all of the file. Everything else is asked for once more and
     streamed to the disk. A file is saved whole or not at all.
3. **`MirrorFinisher`** runs once everything is there. It names the files (`assignLocalPaths`), rewrites the links in
   pages and styles, and then moves the files into place. A file that fails isn't linked to: those that link to it are
   written again.
4. **`mirror.json`** says "unfinished" until the last file is in place. An update that is stopped before that leaves a
   finished copy as it was.

### Names and links

- **A folder for each host,** then the path of the address. `/` and `/docs/` become `index.html`, and `/about` becomes
  `about.html`. A query becomes a short code: `/list?page=2` is `list__q-<code>.html`.
- **The ending says what the file is,** as a browser opens files from disk by it. A picture sent as WebP from
  `/photo.jpg` is `photo.jpg.webp`.
- **Every name works on Windows, macOS and Linux:** without their special characters, device names and long paths. Names
  that differ only in letter case, or in the way an accent is written, get different files.
- **The same files always get the same names,** whatever order they arrived in.
- **A link** to a saved file becomes a relative path. Any other becomes a full address, and works online.

## Judging a link

| Result | When |
|---|---|
| ok | The last answer is below 400 |
| broken | No answer, a certificate that browsers refuse, more than 20 redirects, or an error such as 404 or 500 |
| blocked | 401, 403, 429, 451, 999, or the header of a known bot check |
| skipped | Not asked for, on purpose: `robots.txt`, a filter, `--no-external` |
| not checked | The crawl ended first, or the failure says nothing about the address |

- **"Blocked" is about who asks, not about the page.** Counting it as broken would send people to repair links that
  work. So `--fail-on-broken` leaves it out.
- **Only errors of the address itself count as broken.** A browser that crashes says nothing about the site: what fails
  then is "not checked".
- **An error on `HEAD` is asked again with `GET`,** since many servers answer `HEAD` wrongly. A page that Chrome can't
  open is also asked for once without it.
- **`robots.txt` that gives a server error** closes the site to us, as its standard (RFC 9309) asks. Those pages are
  skipped, with the reason, and the report is partial. A 404 means that there are no rules.
- **An incomplete certificate chain** is a mistake that Chrome repairs and Node doesn't. After the first such failure,
  that site is asked through Chrome only (`PageClient`).

`answerStatus.ts` has the statuses. The details are in [S1-07](backlog/specs/S1-07-link-checker.md).

## Politeness

- **It says who it is:** the tool's name is in the user agent, and nothing hides that the browser is automated.
- **`robots.txt`** holds for pages, and in a mirror for files that a page only links to. It doesn't hold for the start
  addresses, which the user chose, or for what a page needs to be shown.
- **The rules below hold for what the tool asks for itself:** opening a page, and checking or saving a file. What Chrome
  loads for an open page doesn't wait, as with any visitor.
- **The delay** counts from the start of one request to the start of the next, for each host name, pages and files
  together. A longer `Crawl-delay` wins, however long it is.
- **At most two requests at once** go to any other site.
- **After a 429** the host is left alone for as long as it asks, up to a minute. The address is "blocked" when the host
  asks for longer, or answers 429 again after three such pauses.
- **Nothing gets around a bot check.** Please don't add anything that does: see "Bot checks" in the
  [sprint plan](backlog/SPRINT_1_PLAN.md).

## The reports

`report.json` is the whole result: the type `CheckReport` in `src/types/report.ts`. The other files are made from the
same object, so they can't disagree.

| File | Made by | Note |
|---|---|---|
| `report.html` | `reportHtml.ts`, `reportScript.ts` | One file. Its lists are data, and a script puts them on the page as text |
| `report.json` | `reportJson.ts` | Written in pieces: JavaScript can't hold a text of more than about 500 million characters |
| `urls.csv` | `reportText.ts` | Text that a spreadsheet would take for a formula gets a `'` in front |
| `broken.txt` | `reportText.ts` | |
| `sitemap.xml` | `sitemap.ts` | One site a file, so a check of several sites writes several |

**Whatever comes from a crawled page is hostile:** titles, link texts, addresses. `buildCheckReport` cleans it once for
all files, and each file escapes it in its own way. The HTML report's Content-Security-Policy allows its own script and
styles only, and no requests.

**Secrets:** no result has the user name or password of a web address, or the values of headers and cookies. Addresses
keep their queries, tokens included, because the address is what the report is about. Logs hide those too (`redact.ts`).

## The app's server

`startAppServer` is behind both `webspider gui` and the desktop window. Jobs run inside the server's process, two at a
time, with the same processors as the command line. The page gets their progress as a stream of numbered events, and
after a break it asks for those since the last one it has.

### Two addresses

| | The app | Results |
|---|---|---|
| Address | `http://127.0.0.1:<port>` | `http://<random name>.localhost:<other port>` |
| Shows | The page and its API | One report or mirrored site for each name |
| Can start something | With the secret | No |

**Mirrored sites are hostile too.** Their scripts run when a copy is opened. On a name of its own, a copy can't read the
app, another result, or the cookies of other things on this computer. That is why it isn't `127.0.0.1` with another
port: browsers share cookies between ports.

### The secret

1. Whoever starts the app opens `http://127.0.0.1:<port>/#start=<code>`. The code works once, within ten minutes, and
   what follows `#` is never sent to a server.
2. The page takes the code out of its address, sends it to `/api/session`, and gets the secret.
3. Every other request to the API needs the secret in its `Authorization` header. It is kept in that tab only.

### What the page may ask

- **Every request is judged by its headers first,** before its body is read: the `Host`, the `Origin`, the secret, the
  type and the length (`requestGuard.ts`). So another website in the same browser gets nowhere, and neither does a name
  that somebody makes lead to this computer.
- **A request never names a program or a path.** It picks a browser from those that were found, and a folder by its name
  in `WebSpiderOut`, by an earlier job, or by the id of one that the user picked in the desktop window.
- **No path of a request reaches the disk.** The server compares it with a list: the page's files, a report's files, or
  what `mirror.json` names.

[S1-11](backlog/specs/S1-11-app-server.md) has the whole API, and what was tried against it.

### The page

`src/app/` is plain TypeScript without a framework. The state is in one place (`AppStore`), events change it, and views
read it. Text from a job only ever becomes a text node. The words of the form are in `settingFields.ts`.

## The desktop window

`npm run gui` starts Electron with `electron/main.ts`, which starts the same server and shows the same page. The window
gives the page nothing extra: no Node, no preload script and no messages. Two things go through the server instead:
picking a folder, and showing a job's folder.

- **Only `main.ts` imports Electron.** Elsewhere, that import would download it, also in tests.
- **The window goes nowhere but to the app.** Other addresses open in the user's browser.
- **Its session is in memory,** so the secret never reaches the disk.
- **Closing it** asks when jobs still run, then waits for their results. Windows doesn't tell a program with windows
  about Ctrl+C, so `scripts/gui.ts` passes it on.

## Choices that may surprise you

| Choice | Why |
|---|---|
| Pages are opened in a real browser, though that is slower | Many sites are empty without their scripts |
| Every page gets a new tab | In a used one, the last page's timers and refreshes go on, and can disturb the next page |
| Files are checked with Node's own HTTP client, not Playwright's | Playwright's always downloads the whole file, and keeps it |
| Pages and link checks have a queue each | A dead site elsewhere would hold up the pages |
| `robots.txt` that the browser has to fetch uses a second set of tabs | With one set, a page could wait for a tab that it holds itself |
| A mirror's files are named at the end | Only then is it known what was saved, so what a link can lead to |
| A mirrored page is edited in place: its links, where its forms go, its character set, and what the next row names | Everything else stays as it was, mistakes in the HTML included. An HTML library would rewrite the page |
| A mirrored page loses its Content-Security-Policy, and `integrity` and `crossorigin`, except on `<script>` and `<link>` tags whose file stays online | With them, Chrome refuses files from disk |
| Saved text that isn't plain ASCII starts with a byte order mark, unless it is a file of more than 20 MB, which is saved as it was sent | A page or script without a label is then read in the right character set |
| `keepNames` is off in esbuild, and `tsx` never runs the crawl | Both wrap functions in a helper that a web page doesn't have, and then no page can be read |
| The app doesn't remember settings in the browser | Its port changes, and the next program on that port could read them |
| The browser's sandbox is always on, and the tool fails without it | It opens pages that nobody has looked at |

The choices that the owner reviews are in [SPRINT_1_DECISIONS.md](backlog/SPRINT_1_DECISIONS.md).

## Tests

- **Unit tests** are beside each module, without the internet or a browser. Some start a server on this computer.
- **End-to-end tests** in `test/e2e/` run the built program, or real Chrome, against a site that the test starts itself
  (`test/fixtures/fixtureSite.ts`). No test touches a real site.
- **`scripts/docs.test.ts`** compares the README with the code: options and their defaults, the app's names for them,
  limits, exit codes, quoted messages, Node's versions. In this document it checks only the links. What an option does,
  and all other text, has to be kept true by hand.

# S1-05: Browser

Finds and starts Chrome or Edge, limits how many pages are open, loads a page, and reads its links. Used by S1-07 and
S1-10. Also the local fixture site every end-to-end test uses.

## Kept from the prototype

- `--browser` takes `chrome`, `msedge`, `chromium` (also `edge`, `google`), a path, or `auto`: the program in
  `CHROME_PATH` or `BROWSER_PATH`, or else the first of Chrome, Edge and Chromium that is installed.
- `--headed`, `--profile`, `--lang`, `--ignore-https-errors`, `--header`, `--cookie`, `--user-agent`, `--block-media`
  and `--wait`. The window is 1366 × 900.
- A page counts as ready when it has loaded and its network has been quiet for half a second, or after 3 more seconds.
- Dialogs, pop-ups and downloads never stop a crawl.
- The link kinds and their labels in reports, such as `img:srcset`.

## Design

| File | What |
|---|---|
| `src/lib/browserFinder.ts` | `findBrowsers()` lists the installed browsers; `getBrowserPath(choice)` turns `--browser` into a program |
| `src/lib/browserProfile.ts` | `checkProfileDir(dir)`: refuses a profile that can't be used safely |
| `src/lib/userAgent.ts` | `buildUserAgent(version)` |
| `src/lib/browserClient.ts` | `BrowserClient.launch(options)` starts a browser and gives a `BrowserSession` |
| `src/lib/requestRules.ts` | Which requests get `--header` values, and which `--block-media` stops |
| `src/lib/pagePool.ts` | `PagePool.run(task)`: gives the task a page of its own, at most so many at once |
| `src/lib/pageLoader.ts` | `loadPage(page, url, options)`: opens an address and says what came back |
| `src/lib/pageExtractor.ts` | `extractPage(page, options)`: the links, styles and ids of the page shown |
| `src/lib/srcset.ts` | `findSrcsetLinks(srcset)`. S1-09 reuses it |
| `src/lib/metaRefresh.ts` | `findRefreshLink(content)`, for `<meta http-equiv="refresh">`. S1-09 reuses it |
| `src/lib/htmlSpace.ts` | `trimHtmlSpace(text)`: removes the white space a browser ignores around an address |
| `src/lib/cancel.ts` | Gains `waitWithTimeout`, for work that has no time limit of its own |
| `src/types/browser.ts` | The types callers share |
| `test/fixtures/` | `fixtureSite.ts`, `sampleSite.ts` (a small website for it) and `testBrowser.ts` (starts the browser for a test) |

### Starting the browser

- **The user agent** is Chrome's usual one for this system and the browser's major version, then our name and version:
  `Mozilla/5.0 (…) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 WebSpiderLinkSleuth/0.3.0`.
  `--user-agent` replaces all of it. Nothing hides that the browser is automated: `navigator.webdriver` stays `true`.
- **The version** comes from the running browser. With a profile, the user agent must be known before the start, so
  the browser is first started for a moment with an empty temporary profile. `chrome --version` isn't used: on Windows
  it opens a window. The files beside `chrome.exe` don't tell either: a waiting update puts a second version there.
- **Chrome's sandbox stays on.** Playwright turns it off unless told otherwise.
- **`--header` values go only to the site being checked:** the caller says which addresses those are (`isOwnUrl`).
  Pages from `session.newPage()` send them, and each step of a redirect is looked at by itself. Known limit: frames of
  other sites ask the user's site without them. (Changed by the sprint's leftover nits sweep. Before it, a redirect
  took them along to other sites.)
- **`--cookie` values** are set for each start address's origin. One the browser refuses is an error.
- **Service workers are blocked:** one could answer for the site from its cache and hide a broken page. A profile's
  existing ones still run.
- **Closing:** `close()` may be called more than once, ends every page, and gives an error if the browser isn't gone
  after 15 seconds. A failure or a cancel during the start closes what was started. If this program ends without
  calling it, even killed, the browser ends with it; only a kill leaves the temporary folder behind.
- **Ctrl+C is the caller's:** Playwright's own handlers are off, because they would end the program before the report
  is written.

### Profiles

A profile is the user's data: this part never deletes or changes a file in it, and Chrome does only what it always
does. `checkProfileDir` refuses, before anything starts:

| Refused | Why |
|---|---|
| A profile that is open in a browser | Chrome would open a window in that browser and end, without an answer |
| The browser's own default folder, or one inside it | Chrome 136 and later doesn't allow it, and it holds the user's daily profile |
| A file | |
| On Windows, a profile whose lock file can't be opened for another reason, such as a read-only one | Chrome couldn't use it either, and the error says why |

### Pages

- **Each task gets a new page,** closed when the task ends. A page used again keeps running the last one's scripts,
  timers and refreshes: they can interrupt the next load, or request things outside the site's delay. A new page takes
  about 50 ms.
- With a window or a profile, one blank page stays open: Chrome ends with its last window.

### Loading

`loadPage` gives a `PageLoad` for every HTTP answer, whatever its status, and throws only when there was none (or the
page never finished parsing).

| Field | What |
|---|---|
| `finalUrl`, `status`, `headers` | Of the last answer. Addresses here and in `redirects` are keys (S1-03's `getUrlKey`) |
| `contentType` | From the header, in lower case without parameters; the browser's own guess when there is none |
| `redirects` | `{ url, status }` for every step before `finalUrl` |
| `isHtml` | The page now shows it as HTML, so it can be read. `false` for a download, a PDF, an image, text, a 204, an error without a body |
| `isComplete` | `false` when a part of the page, such as an image, was still loading when the time ran out |
| `response` | Playwright's response, for S1-10 to get the body |

- **A page that sends the browser on** (a script, or a refresh of 0 seconds) counts as a redirect: its step has the
  page's own status, such as 200, and the result is about the page that came after. When that one doesn't open,
  `loadPage` throws. This holds until `loadPage` returns: a page that comes during `--wait`, or while the last one is
  read, gets the same waits. When the time is up already, the last page is read once all its HTML is there, and counts
  as incomplete. One that never stops sending the browser on is an error.
- **Known limit:** a page can still send the browser on just after that, while `extractPage` reads it. `extractPage`
  then throws, or reads the next page, whose address is each link's `frameUrl`.
- **The time limit** is for the page to load. One that is still loading then gets up to 5 seconds more to be read, and
  `--wait` comes on top.
- **Only 301, 302, 303, 307 and 308 with a `Location` are redirects.** Chrome shows the others, such as 300, as the
  page.

### Links

`extractPage` gives `title`, `baseUrl`, `ids` (a `Set`), `links`, `styles` and `unreadableFrames`. It throws when the
page can't be read, or doesn't answer in time: never an empty result.

A link has these fields:

| Field | What |
|---|---|
| `raw` | The address as written, without the spaces around it. Resolve it against `base` |
| `kind` | `link` (a page to visit), `asset` (a file the page uses) or `frame` |
| `tag` | Where it was, below. Shown in reports |
| `text` | The link's text, its picture's `alt`, or its `title`, at most 200 characters. For `<link>`, its `rel` |
| `rel` | For `<link>`, in lower case |
| `base` | The base address of its document, `<base>` included |
| `frameUrl` | The address of its document |

| Found in | `tag` | `kind` |
|---|---|---|
| `<a href>`, `<area href>`, SVG's `<a>` | `a`, `area` | `link` |
| `<meta http-equiv="refresh">` | `meta-refresh` | `link` |
| `<link href>`, `<link imagesrcset>` | `link`, `link:imagesrcset` | `asset` for style sheets, icons, manifests and preloads. Not reported for `canonical`, `dns-prefetch`, `preconnect`, `pingback` and `webmention`. Otherwise `link` |
| `<iframe src>`, `<frame src>` | `iframe`, `frame` | `frame` |
| `src` of `<script>`, `<img>`, `<source>`, `<video>`, `<audio>`, `<track>`, `<embed>`, `<input type="image">` | The element's name | `asset` |
| `srcset` of `<img>` and `<source>`, one per candidate | `img:srcset`, `source:srcset` | `asset` |
| `<video poster>`, `<object data>` | `video:poster`, `object` | `asset` |
| `background` of the body and of tables | `background` | `asset` |
| SVG's `<image>`, `<use>` and `<feImage>`, `href` or `xlink:href` | The element's name | `asset`. Not reported when it starts with `#`: that is in the same document |

- **Styles** are the text of each `<style>` and `style="…"`, with `base` and `frameUrl`. S1-03's `findCssLinks` reads
  them.
- **Frames and open shadow roots** are read too. A frame that can't be read within 5 seconds is in
  `unreadableFrames`, as `{ url, error }` with one line to show; its own address is still a link of the page.
- **`ids`** are the `id`s and `<a name>`s of the main document: where a `#fragment` can lead.
- **Not reported,** as before: form actions (a form is never sent, and asking for its address proves nothing), text in
  `<noscript>`, `<template>` contents, and closed shadow roots, which nothing can read.

The function sent to the page only collects attributes. What they mean is worked out here, where it can be tested.

## The fixture site

`startFixtureSite()` starts a server on a free port of 127.0.0.1. `add(path, answer)` adds an address: a text is an HTML
page, an object can set the status, headers, type, body, a wait before or in the middle of the answer, a redirect, what
`HEAD` gets, byte ranges, or a dropped connection. `requests` lists what was asked for. The same server answers as
`localhost`, which counts as another site.

`addSamplePages(site)` adds a small website with every kind of link, for whole crawls.

## How the callers use it

```ts
const session = await new BrowserClient().launch({ browserPath: getBrowserPath(choice), startUrls, isOwnUrl, … });
const pool = new PagePool(session.context, concurrency, signal);
await pool.run(async (page) => {
	await siteDelay.wait(url);
	const load = await loadPage(page, url.href, { timeoutMs, waitMs, signal });
	if (load.isHtml) content = await extractPage(page, { timeoutMs, signal });
});
await session.close(); // In a finally.
```

- **Everything about one page happens inside `run`:** the page is closed after it. Wait for the site's delay there too,
  just before `loadPage`: before `run`, requests would bunch up while they wait for a page.
- **S1-07, S1-10: `status` can be an error** although `loadPage` didn't throw. `finalUrl` can be on another site.
- **S1-07, S1-10: after a failure, look at `session.isRunning()`.** When it is `false` the browser crashed, which says
  nothing about the site: stop, and report what is left as not attempted.
- **S1-07, S1-10: requests with `session.context.request`** get the user agent and cookies, but not the `--header`
  values: add `session.getOwnHeaders(url)`. Follow redirects one by one (`maxRedirects: 0`) with the headers for each
  address, or they go to other sites too.
- **S1-07: `isComplete: false`** isn't an error, but worth a debug line, as are `unreadableFrames`.
- **S1-07:** a link inside a frame of the same site is found twice: here, and when the frame is checked as a page.
- **S1-08, S1-11, S1-13: handle Ctrl+C and closing** by aborting the crawl's signal, then `session.close()`. S1-08
  splits `--cookie` at the first `=`, and its error mustn't repeat the value.
- **S1-08's bundle** must be built without `keepNames`, or `extractPage` fails on every page (it says so).
- **S1-09:** a new address in a `srcset` mustn't hold white space, or start or end with a comma: escape those.
  `findSrcsetLinks` and `findRefreshLink` give the positions to replace.
- **S1-11: a request may choose only from `findBrowsers()`,** by its `kind` or its place in the list. Never pass text
  from a request to `getBrowserPath`: it accepts any program.
- **https on the fixture site,** which `--ignore-https-errors` is about: `startFixtureSite(certificate)`, since S1-07b.
  `makeTestAuthority()` makes the certificate during the test, because this repository mustn't hold a private key.

## Defects in the prototype

**Run** = reproduced; **Read** = seen in the code. Each has a test here, unless the last column says otherwise.

| Defect | How | Test |
|---|---|---|
| Under `tsx` no link is found on any page, and the page counts as read | Run | Also tried by hand: `extractPage` now throws there |
| The page pool opens more pages than its limit | Run | |
| Asking Chrome for its version on Windows may open a window | Read | |
| A frame that can't be read is left out without a word | Read | |
| A page with an endless script holds up the crawl for ever: reading a page has no time limit | Run | |
| A page that sends the browser on (script or refresh) gets the links of the page after it | Run | |
| An error without a body (404, 500) is reported as a network failure, without its status | Run | |
| One image that never arrives makes the page count as broken | Run | |
| Pages used again keep running the last page's scripts, and a crashed page is used again | Read | |
| Tasks waiting for a page wait for ever when the pool closes | Read | |
| `--header` values, such as a password, go to every site a page uses or links to | Run | |
| The browser runs without its sandbox | Read | |
| A refused cookie is ignored, so the site is checked as somebody not logged in | Run | |
| When setting up fails after the start, the browser stays running | Read | |
| Ctrl+C ends the program before the report is written | Read | S1-08, which handles it |
| Starting with a profile that is open opens a window in the user's browser | Read | |
| Playwright's key store switches make Chrome unable to read a profile's logins on macOS and Linux | Read | Not tested: the tests have no such profile |
| A form with a field named `id` loses its own id, so links to it count as broken | Run | |
| `srcset`: addresses with commas are cut, and everything after a first `data:` address is lost | Run | |
| A refresh without `url=`, or with a space or semicolon in its address, is missed or cut | Read | |
| Links in shadow roots, `imagesrcset`, SVG's `xlink:href` links and two kinds of Apple icons are missed | Read | |
| A no-break space in an address is removed, hiding a broken link | Read | |
| A link with only a picture has no text in the report | Read | |
| A file named `chrome` in the current folder is started instead of Chrome | Read | |
| `CHROME_PATH` with a wrong path is ignored without a word | Read | |
| The fixture's second server listens on every network address | Read | |

The prototype has no switch that hides automation or changes the browser's fingerprint, and none was added.

## S1-05 review (PR #5)

The first review, of 2bd0cfd, found four defects and eight nits. All were right in the main point and are fixed; each
test was seen to fail before its fix, unless the row says otherwise. Nit 5 has none of its own: the older tests of a
busy page and of an image that never arrives cover both sides of it.

| # | Finding | Outcome |
|---|---|---|
| 1 | `loadPage` rejects when a page sends the browser on just as it is read | Fixed: the next page gets the same waits, until the time is up. The case after `loadPage` returns is a known limit (Loading) |
| 2 | A 300 with a `Location` counts as a redirect, so `loadPage` throws | Fixed: only the five statuses Chrome follows. Without a body Chrome shows an empty HTML page, so `isHtml` is `true` there, as for an empty 200 |
| 3 | When setting up and then closing the browser both fail, the first error is lost | Fixed |
| 4 | The fixture site's test doesn't check which network address it listens on | Fixed: `getListenAddress()`. It listened on the right one, so the test passed at once |
| 5 | Nit: reading a page gets the whole time limit again | Fixed: the time left, but at least 5 seconds (or the time limit, when shorter). Only the time left, as suggested, would lose every page with an image that never arrives |
| 6 | Nit: a browser path that can't be looked at throws | Fixed: it counts as missing |
| 7 | Nit: spaces around a path given to `--browser` | Fixed, for `CHROME_PATH` and `BROWSER_PATH` too |
| 8 | Nit: a unit test needs an installed browser | Fixed: it is an end-to-end test now |
| 9 | Nit: only one kind of Apple icon is tested | Fixed: the other three have a test. They worked, so it passed at once |
| 10 | Nit: `AnswerLog`'s constructor adds listeners, and it matches answers to pages by address only | Fixed: `listenTo()`, and the answers themselves are matched. A page that reloads itself and gets a 204 or an empty error showed the difference |
| 11 | Nit: a frame's address is read after its links | Fixed: the document gives its address with its links |
| 12 | Nit: any lock file that can't be opened means "open in a browser" | Fixed: only one that is held does. Others give the system's reason |

**Fix check 1,** of 2734f53: 1 to 9, 11 and 12 are fixed. What it found, each fixed with tests that failed before:

| Finding | Outcome |
|---|---|
| N1. A page that is still loading when the time is up, and then sends the browser on once, fails as one that never stops | Fixed: the next page is read, with what is left of the time for reading. It also waits until all of that page's HTML is there, or links would be missed |
| Rest of 10. A 204 or a download counts as the page once a script shows its address | Fixed: an answer whose request Chrome gave up is never the page |

Leftover nits (fix check 1):

- `src/lib/pageLoader.ts`, `loadPage`: whether the time is up is looked at before `--wait`, not after it, so a page that
  comes during `--wait` gets the full waits only when the time wasn't up before it.

**Fix check 2,** of 232b8c2: no defect. N1 and the rest of 10 are fixed.

Leftover nits (fix check 2):

- `src/lib/pageLoader.ts`, `getShownType`: when the next page came before the reading began, and its HTML doesn't all
  arrive in time, the error says that the page is too busy, not that it didn't finish loading.

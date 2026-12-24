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
| `src/lib/cancel.ts` | Gains `waitWithTimeout`, for work that has no time limit of its own |
| `src/types/browser.ts` | The types callers share |
| `test/fixtures/fixtureSite.ts`, `sampleSite.ts` | The fixture site, and a small website for it |

### Starting the browser

- **The user agent** is Chrome's usual one for this system and the browser's major version, then our name and version:
  `Mozilla/5.0 (…) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 WebSpiderLinkSleuth/0.3.0`.
  `--user-agent` replaces all of it. Nothing hides that the browser is automated: `navigator.webdriver` stays `true`.
- **The version** comes from the running browser. With a profile, the user agent must be known before the start, so
  the browser is first started for a moment with an empty temporary profile. `chrome --version` isn't used: on Windows
  it opens a window. The files beside `chrome.exe` don't tell either: a waiting update puts a second version there.
- **Chrome's sandbox stays on.** Playwright turns it off unless told otherwise.
- **`--header` values go only to the site being checked:** the caller says which addresses those are (`isOwnUrl`).
  Known limit: when a page of the site redirects elsewhere, Playwright repeats them to that address too.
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
| `finalUrl`, `status`, `headers` | Of the last answer |
| `contentType` | From the header, in lower case without parameters; the browser's own guess when there is none |
| `redirects` | `{ url, status }` for every step before `finalUrl` |
| `isHtml` | The page now shows it as HTML, so it can be read. `false` for a download, a PDF, an image, text, a 204, an error without a body |
| `isComplete` | `false` when a part of the page, such as an image, was still loading when the time ran out |
| `response` | Playwright's response, for S1-10 to get the body |

- **A page that sends the browser on** (a script, or a refresh of 0 seconds) counts as a redirect: its step has the
  page's own status, such as 200, and the result is about the page that came after.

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
- **Frames and open shadow roots** are read too. A frame that can't be read is in `unreadableFrames` with its error;
  its own address is still a link of the page.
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

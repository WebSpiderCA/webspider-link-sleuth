# S1-07: Link checker, the crawl

Finds every link of a site from its start addresses, checks each one, and gives what it found to the reports (S1-06).
Used by S1-08 (command line) and S1-11 (app server). S1-10 (site mirror) uses the crawl pieces under "Shared with the
mirror".

## Kept from the prototype

- Pages of the site are opened in Chrome and their links read. Files, and addresses elsewhere, are only asked for: they
  are never opened or crawled. Style sheets are read for what they load, wherever they are.
- `--depth`, `--concurrency`, `--delay`, `--timeout`, `--wait`, `--max-urls`, `--include`, `--exclude`, `--same-domain`,
  `--ignore-robots`, `--no-external`, `--no-anchors`, `--check-mailto` and `--block-media`, with their meaning.
- Start addresses are always opened, whatever the filters and `robots.txt` say. They count as depth 0, also past
  `--max-urls`.
- A page in a frame is a page one click further. Links of schemes that can't be checked are counted.
- A redirect gets a record, and so does the address it leads to.

## Design

`CheckProcessor` → `SiteChecker` → the pieces below. Types are in `src/types/crawl.ts`.

| File | What | Mirror |
|---|---|---|
| `crawlScope.ts` | `CrawlScope`: the start addresses, which addresses are the site's own, the filters, the site's login | yes |
| `crawlSession.ts` | `startCrawl(options)`: starts the browser and everything a crawl shares; `stop`, `close` | yes |
| `httpClient.ts` | `HttpClient`: one HTTP request with Node, its body read only when asked for | yes |
| `siteAccess.ts` | `SiteAccess`: when a request may start: the site's delay, requests at once, pauses after 429 | yes |
| `siteClient.ts` | `SiteClient`: a request outside a page, made as the browser would: cookies, headers, login, redirects | yes |
| `pageVisitor.ts` | `PageVisitor`: `robots.txt`, then an address opened in a page of its own, tried again when it's worth it | yes |
| `foundLinks.ts` | `findPageLinks`, `findCssFileLinks`: what a page or a style sheet links to, resolved | yes |
| `crawlProgress.ts` | `CrawlReporter`: the events for S1-08 and S1-11 | yes |
| `answerStatus.ts` | `judgeAnswer`: whether an answer means works, broken or blocked | yes |
| `placeLimit.ts` | `PlaceLimit`: so many at once. Taken out of `PagePool`, which now uses it | yes |
| `pageIndexing.ts` | `isNoindex`: reads `X-Robots-Tag` and `<meta name="robots">` | |
| `linkChecker.ts` | `LinkChecker`: whether an address works, without opening it | |
| `anchorChecker.ts` | `AnchorChecker`: links to a part of a page | |
| `mailChecker.ts` | `MailChecker`: mail links | |
| `linkRecords.ts` | `LinkRecords`: one record for each address, the limit of `--max-urls`, places found | |
| `siteChecker.ts` | `SiteChecker`: the crawl itself. Gives `CheckFindings` | |
| `checkProcessor.ts` | `CheckProcessor`: the whole workflow, from the folder check to the written report | |

Changed: `extractPage` also gives `url`, `isNoindex` and `canonicalUrl`; `loadPage` also gives `isCutOff` and
`isShown()`; `SiteDelay` has `pause`; `BrowserLaunchOptions` has `login`; `describeUrl` shows why an address couldn't be
checked.

### Order

- **Pages go level by level:** all pages at depth 1, then all at depth 2. So a page's depth is its real distance, and
  `--depth` cuts at the same place every time. The prototype's depth was that of whichever link came first.
- **Two queues,** each of `--concurrency` tasks: pages, and link checks. A dead site elsewhere, which takes a minute to
  give up on, then doesn't hold up the pages. The delay per site holds for both together.
- **An own address found only by a link check** (behind a redirect from another site, or `/wiki/Node.js`, which looks
  like a file) is opened as a page too, once its answer turns out to be HTML.
- **The end** is when both queues are empty, so mail lookups and style sheets are waited for like everything else.

### Pages

1. `robots.txt` says no: `skipped`. It couldn't be read: `skipped` with `robots-unreachable`, or `broken` when the host
   didn't answer at all.
2. `siteDelay.wait`, then `loadPage`, in a page of its own.
3. **A dropped connection** is tried once more, a second later. **A 429** too, after the pause below.
4. **Chrome couldn't open it:** it is asked for directly, with GET. When that works, the page itself isn't broken: it is
   `ok`, and `failed` as a page to read, with the reason (too busy, or never done loading). When it doesn't, it is broken.
   A page that sends the browser on to an address that doesn't open is broken.
5. **Links are read** when the answer is good and HTML, and the address it ended at belongs to the site, passes the
   filters and is allowed by its `robots.txt`. They are filed under the address that answered.
6. **A page that moved on while it was read** (`isShown()` is false): what was read is kept only when it is certain to be
   that page's. It counts as `partial` or `failed`, and where it went is checked as one of its links.
7. **A page cut off by its own download** (below): `partial`.

- **Frames of other sites** are left out: their links aren't this site's. A frame of the site that couldn't be read makes
  the page `partial`; one that never loaded doesn't, since its own address is checked as a link.
- **A start address that leads to the same host with or without `www.`** makes that host the site too: otherwise a check
  of `example.com` ends after one page. When it leads anywhere else, the log says so.

### Checking a link without opening it

Made with Node's own HTTP client. Playwright's `context.request` always downloads the whole body and keeps it.
It sends what the browser would: the user agent, the browser's cookies for the address, `Accept-Language`, `--header`
values and the login for the site's own addresses only. Certificates are checked against Node's list and the computer's.

| Step | |
|---|---|
| 1. `HEAD` | At most 10 seconds. Good with any status below 400. 429 and a challenge page aren't asked again with GET |
| 2. `GET` | When `HEAD` gave another error, or no answer. It stops after the headers. Not after a refused connection, an unknown host or a bad certificate: GET would get the same |
| Style sheets | `GET` at once, body included: at most 10 MB |

- **Redirects:** one at a time, at most 20, as Chrome does. Each step waits for its site's delay and gets the headers for
  its own address. Cookies set on the way are sent on, but not kept.
- **At most 2 requests at once** to one other host. The site's own are limited by `--concurrency`.
- **429:** the host gets no request for as long as `Retry-After` says, at most 60 seconds, or 5 seconds without one;
  after that at most one a second. The address is then tried once more. A longer `Retry-After`, or a fourth pause for the
  same host, means `blocked` at once.
- **A dropped connection** (GET): once more, a second later. A host that isn't there, or refuses: no.

### Broken or blocked

| Answer | Status |
|---|---|
| Below 400 | `ok`, or `redirect` when it ended elsewhere |
| 401, 403, 429, 451 and 999 | `blocked`: they are about who asks, not about the page. 999 is LinkedIn's own |
| Any status with a challenge's header: `cf-mitigated: challenge`, `x-amzn-waf-action: challenge` or `captcha`, `x-vercel-mitigated: challenge` or `deny` | `blocked` |
| Other 4xx and 5xx, no answer, more than 20 redirects | `broken` |

- Nothing tries to get past any of them. A challenge page isn't read.
- **Known limit:** a challenge page sent with status 200 and none of these headers counts as a page.

### Anchors

- `#name` is looked up in the ids and `<a name>`s of the target page by S1-03's `hasFragmentTarget`: the HTML standard's
  rules, `#`, `#top` and percent-encoding included.
- Only for pages that were read. A link to an address that redirects is looked up where it leads, unless the redirect
  names a part of its own.
- `#/…` and `#!…` aren't looked up: single-page apps use them as addresses, and no element has such an id.

### Mail links

- Each address in the link is checked for its form: several with commas, `to=`, and percent-encoding included. A link
  without any address (`mailto:?subject=…`) is fine: it is how "share by mail" works.
- `--check-mailto`: the domain must have a mail server (MX), or else an address (A or AAAA), as the mail standard says
  (RFC 5321, section 5.1). A domain that says it takes no mail (RFC 7505) is broken. Each domain is looked up once.
- 5 seconds for a lookup. When the lookup itself fails, that says nothing about the address: `unchecked`, with the error.
- Nothing is ever sent, and no mail server is contacted.

### Events

`onEvent` gets a `CrawlEvent`:

| `type` | When |
|---|---|
| `phase` | Once each: `starting` (the browser), `crawling`, `writing` (the report) |
| `result` | Each time an address gets its result. Rarely twice for one address, when a file turns out to be a page |
| `progress` | The counts so far, at most four times a second, and once at the end of the crawl |

An error in a listener is logged and doesn't stop the crawl.

### Cancel and failure

- A cancel ends every wait. What was running or waiting stays `unchecked`; what was finished is in the report.
- When the browser is gone, nothing that fails says anything about the site: the crawl stops with `stopReason: "failed"`.
- Either way `CheckProcessor` writes the report. It throws only when there is nothing to report: a wrong setting, a
  report folder that can't be written, a browser that doesn't start; or when the report couldn't be written.

### A page that starts a download while it loads

Reproduced: `loadPage` waited until its time ran out and failed. Chrome stops reading a page as soon as its script goes
to another address, before it knows that there is nothing to show there (a file, or a 204). What follows the script is
never shown, to a visitor either, and Chrome never reports the page as loaded. `loadPage` now notices the given-up
request, and gives the page with `isCutOff: true`.

## Defects in the prototype

**Run** = reproduced; **Read** = seen in the code. Each has a test here.

| Defect | How |
|---|---|
| `--no-anchors` does nothing | Run |
| A link that answers `HEAD` with 404 but opens normally is broken | Run |
| Links past `--depth` are left out without a word | Run |
| The report can be written before mail lookups finish, marking good addresses broken | Read |
| Files are downloaded whole to check a link, and kept in memory for the whole crawl | Read |
| A page's depth is that of the first link to it that was seen, so `--depth` leaves out pages at random | Read |
| A check of `example.com` that leads to `www.example.com` reads no page | Read |
| Links in frames of other sites, such as adverts, are checked and reported as the page's own | Read |
| Anchors on links to an address that has the page's own key are checked, those on file-like addresses never | Read |
| A 429 or a dropped connection is a broken link at once | Read |
| `mailto:a@example.com,b@example.com`, `mailto:a%40example.com` and `mailto:?subject=x` are broken | Read |
| A domain without MX but with an address is broken; so is any domain when the computer's DNS doesn't answer | Read |
| Links in style sheets left out by a filter or `--no-external` aren't in the report | Read |
| An invalid address in a style sheet is dropped without a word | Read |
| The start address's user name and password are used for the page itself but not for its files | Read |
| Style sheets over 2 MB are ignored without a word | Read |
| A page that can't be read is reported broken, although it opens | Read |
| `robots.txt` isn't asked about where a redirect ends | Read |

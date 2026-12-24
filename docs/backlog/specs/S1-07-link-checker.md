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

## Two pull requests

The whole part is about 7,900 added lines, over the limit of 6,000, so it is split where the shared code ends. Both
halves were written and tested together, against each other.

| | What | State |
|---|---|---|
| S1-07a | What any crawl needs: the rows with "a" below, `loadPage`'s cut-off pages, noindex and canonical in `extractPage`, the login | Merged (PR #8) |
| S1-07b | The link check: the rows with "b" | In the second pull request, with two additions: incomplete certificate chains, and the character set of style sheets |

## Design

`CheckProcessor` → `SiteChecker` → the pieces below. Types are in `src/types/crawl.ts`.

| File | What | Half |
|---|---|---|
| `crawlScope.ts` | `CrawlScope`: the start addresses, which addresses are the site's own, the filters, the site's login | a |
| `crawlSession.ts` | `startCrawl(options)`: starts the browser and everything a crawl shares; `stop`, `close` | a |
| `httpClient.ts` | `HttpClient`: one HTTP request with Node, its body read only when asked for | a |
| `pageClient.ts` | `PageClient`: the same request made by Chrome, for a site whose certificate chain is incomplete | b |
| `browserErrors.ts` | What an error of Playwright's means. Taken out of `PageVisitor`, which now uses it | b |
| `siteAccess.ts` | `SiteAccess`: when a request may start: the site's delay, requests at once, pauses after 429 | a |
| `siteClient.ts` | `SiteClient`: a request outside a page, made as the browser would: cookies, headers, login, redirects | a |
| `redirectCookies.ts` | `parseSetCookies`, `updateCookies`: the cookies set on the way to an address | a |
| `pageVisitor.ts` | `PageVisitor`: `robots.txt`, then an address opened in a page of its own, tried again when it's worth it | a |
| `foundLinks.ts` | `findPageLinks`, `findCssFileLinks`: what a page or a style sheet links to, resolved | a |
| `crawlProgress.ts` | `CrawlReporter`: the events for S1-08 and S1-11 | a |
| `answerStatus.ts` | `judgeAnswer`: whether an answer means works, broken or blocked | a |
| `placeLimit.ts` | `PlaceLimit`: so many at once. Taken out of `PagePool`, which now uses it | a |
| `pageIndexing.ts` | `isNoindex`: reads `X-Robots-Tag` and `<meta name="robots">` | a |
| `linkChecker.ts` | `LinkChecker`: whether an address works, without opening it | b |
| `anchorChecker.ts` | `AnchorChecker`: links to a part of a page | b |
| `mailChecker.ts` | `MailChecker`: mail links | b |
| `linkRecords.ts` | `LinkRecords`: one record for each address, the limit of `--max-urls`, places found | b |
| `checkResults.ts` | What an answer, a redirect or a refusal by `robots.txt` puts in a record | b |
| `pageReading.ts` | `readPage`: a page's content, and whether all of it is there | b |
| `crawlPlan.ts` | `CrawlPlan`: what happens to each address: open, check or skip; and its result | b |
| `siteChecker.ts` | `SiteChecker`: the crawl itself | b |
| `checkProcessor.ts` | `CheckProcessor`: the whole workflow, from the folder check to the written report | b |

S1-10 uses all of "a", and gets `pageClient.ts` with it, as "How the callers use it" says.

Changed: `extractPage` also gives `url`, `isNoindex` and `canonicalUrl`; `loadPage` also gives `isCutOff` and
`isShown()`; `SiteDelay` has `pause`; `BrowserLaunchOptions` has `login`; `describeUrl` shows why an address couldn't be
checked (b); `SiteClient` gets a `PageClient` (b).

### Order

- **Pages go level by level:** all pages at depth 1, then all at depth 2. So a page's depth is its real distance, and
  `--depth` cuts at the same place every time. The prototype's depth was that of whichever link came first.
- **Two queues,** each of `--concurrency` tasks: pages, and link checks. A dead site elsewhere, which takes a minute to
  give up on, then doesn't hold up the pages. The delay per site holds for both together.
- **An own address found only by a link check** (behind a redirect from another site, or `/wiki/Node.js`, which looks
  like a file) is opened as a page too, once its answer turns out to be HTML.
- **The end** is when both queues are empty, so mail lookups and style sheets are waited for like everything else.

### Pages

1. `robots.txt` says no: `skipped`. It couldn't be read: `skipped` with `robots-unreachable`, or `broken` when the site
   didn't answer any request at all. One that answers later, or only for other addresses, makes that `skipped` too.
2. `siteDelay.wait`, then `loadPage`, in a page of its own.
3. **A dropped connection** is tried once more, a second later. **A 429** too, after the pause below.
4. **Chrome couldn't open it:** it is asked for directly, with one GET. When that works, the page itself isn't broken:
   it is `ok`, and `failed` as a page to read, with the reason (too busy, or never done loading). When it doesn't, it is
   broken. A page that sends the browser on to an address that doesn't open is broken.
5. **Links are read** when the answer is good and HTML, and the address it ended at belongs to the site, passes the
   filters and is allowed by its `robots.txt`. They are filed under the address that answered.
6. **A page that moved on while it was read** (`isShown()` is false): what was read is kept only when it is certain to
   be that page's. It counts as `partial` or `failed`, and where it went is checked as one of its links.
7. **A page cut off by its own download** (below): `partial`.

- Files, and addresses elsewhere, aren't looked up in `robots.txt`, as before. Pages past `--depth` are, also when only a
  redirect or the answer shows that there is a page.
- **An answer without a content type** counts as a page's when the address looks like a page: Chrome finds out.
- **Frames of other sites** are left out: their links aren't this site's. A frame of the site that couldn't be read
  makes the page `partial`; one that never loaded doesn't, since its own address is checked as a link.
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
| Style sheets | `GET` at once, body included: at most 10 MB. Asked again when a page uses it as one only after its check. Read in the character set of the header, the byte order mark or `@charset`, and else as UTF-8 (`decodeText`, S1-09) |

- **Redirects:** one at a time, at most 20, as Chrome does. Each step waits for its site's delay and gets the headers
  for its own address. Cookies set on the way are sent on by the browser's rules (host, `Domain`, `Path`, `Secure`,
  deleted ones), but not kept.
- **At most 2 requests at once** to one other host. The site's own are limited by `--concurrency`.
- **429:** the host gets no request for as long as `Retry-After` says, at most 60 seconds, or 5 seconds without one;
  after that at most one a second. The address is then tried once more. A longer `Retry-After`, or a fourth pause for
  the same host, means `blocked` at once. A `robots.txt` isn't asked for again then either.
- **A dropped connection** (GET): once more, a second later. A host that isn't there, or refuses: no.

### An incomplete certificate chain

Some servers forget to send the certificate between their own and a trusted one. Browsers find it themselves, Node
doesn't, so every file of such a site would look broken, and every page too, because of its `robots.txt`.

- **Three error codes** of Node's can mean this (`isChainIncomplete`): `UNABLE_TO_VERIFY_LEAF_SIGNATURE`,
  `UNABLE_TO_GET_ISSUER_CERT_LOCALLY` and `UNABLE_TO_GET_ISSUER_CERT`. They can also mean that there is no trusted
  certificate at all, so Chrome decides.
- **`PageClient` asks Chrome:** it opens the address in a page and stops it at the answer's headers, with the `Fetch`
  part of Chrome's DevTools protocol. Nothing is shown, no script runs and nothing else is loaded. The body is read only
  when asked for, in pieces: `robots.txt` and style sheets. Files to download and pictures work the same way.
- **It stands in for `HttpClient`,** one address at a time, inside `SiteClient`. So redirects, delays, the limit for
  other hosts, 429 and second tries stay as they are. The user's headers, cookies and login are sent by Chrome.
- **Once for each origin:** after the first such failure, the origin is asked through Chrome only. Its answer is always
  one to GET, so nothing is asked again after an error (`isFromBrowser`).
- **What Chrome refuses too is broken,** with Chrome's reason. A certificate that is expired, self-signed or for another
  name has other codes: it is broken at once, and Chrome isn't asked.
- **A failure of the browser itself** (`BrowserError`) says nothing about the address: `unchecked`, with the error.
- **Pages of its own:** `PageClient` has a second `PagePool`. A page that is open can need the `robots.txt` of the
  address it was led to, and with one pool it would wait for itself.
- In the report, `method` is `request` for these too: they were only asked for, not read as a page.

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

- `mailto://someone@example.com` is broken: what follows `//` is a server, and no mail address.
- Each address in the link is checked for its form: several with commas, `to=`, and percent-encoding included. A link
  without any address (`mailto:?subject=…`) is fine: it is how "share by mail" works.
- `--check-mailto`: the domain must have a mail server (MX), or else an address (A or AAAA), as the mail standard says
  (RFC 5321, section 5.1). A domain that says it takes no mail (RFC 7505) is broken. Each domain is looked up once.
- 5 seconds for a lookup. When the lookup itself fails, that says nothing about the address: `unchecked`, with the
  error.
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
- When the browser is gone, nothing that fails says anything about the site: the crawl stops with `stopReason:
  "failed"`. Pages fail a moment before Playwright knows that their browser is closing, so such a failure waits up to
  three seconds for that.
- `session.close()` ends every wait and request too: `session.signal` is aborted after it. So work out how the crawl
  ended before closing, as `SiteChecker.runCrawl` does.
- Either way `CheckProcessor` writes the report. It throws only when there is nothing to report: a wrong setting, a
  report folder that can't be written, a browser that doesn't start; or when the report couldn't be written.

### A page that starts a download while it loads

Reproduced: `loadPage` waited until its time ran out and failed. Chrome stops reading a page as soon as its script goes
to another address, before it knows that there is nothing to show there (a file, or a 204). What follows the script is
never shown, to a visitor either, and Chrome never reports the page as loaded. `loadPage` now notices the given-up
request, and gives the page with `isCutOff: true`.

## How the callers use it

```ts
const scope = parseCrawlScope(options); // Throws on a wrong address or filter: before anything else.
const session = await startCrawl(scope, options, logger, signal);
try {
	const decision = await session.visitor.checkRobots(url, scope.isStart(url));
	if (decision.isAllowed) {
		const visit = await session.visitor.visit(url, async (page, load) => { /* Read the page here. */ });
	}
	const read = async ({ openBody }) => save(openBody());
	const answer = await session.client.request(fileUrl, { method: "GET", read });
} finally {
	await session.close();
}
```

- **S1-10: `read` gets every page that answered,** errors and files included: look at `load.status` and `load.isHtml`
  first. It isn't called when nothing answered: `visit.load` is then `null`, with `error`.
- **S1-10: a file is streamed.** `openBody()` gives the body with its compression undone, as it comes, and `readBytes`
  puts at most so many bytes in memory. A connection that breaks in the middle is tried once more, so start the file
  anew each time `read` is called. The time limit is for each wait, not for the whole body. An error of `read`'s own,
  such as a full disk, rejects `request`.
- **S1-10: `request` doesn't reject for a missing answer:** look at `status` and `error`. `judgeAnswer` tells broken
  from blocked. `scope.followStart` must be asked about each start address, or a site that adds "www." isn't mirrored.
- **S1-10: a site with an incomplete certificate chain** needs nothing special: `request` and `robots.txt` go through
  Chrome by themselves, and `openBody()` gives the raw bytes in pieces, as it does from Node.
- **S1-10: after a rejection, look at `session.isBrowserRunning()`.** When it is `false`, call `session.stop(…)` and
  report the rest as not attempted.
- **S1-08, S1-11: `CheckOptions`** wants every setting, in the prototype's defaults: depth `null`, concurrency 4, delay
  100 ms, timeout 30 s, 5,000 addresses. `browser` is a name to show and a program.
- **S1-08, S1-11: `new CheckProcessor(logger, options, { signal, onEvent }).runCheckAction()`** gives the report and its
  files. Cancel by aborting the signal, then wait for it: it still writes the report. When the browser hadn't started
  yet, it rejects with the signal's reason.
- **S1-11: `result` events hold whole addresses,** tokens in their query included, as the report does. Don't log them.
- **S1-08, S1-11: at most 5,000 addresses by default** means that a large site's report is often partial.
- **S1-08's bundle** was tried with the crawl in it: esbuild, `playwright-core` external.

## Measured

A crawl of 50,000 addresses (10,000 pages with 70 links and 200 ids each, 40,000 files of 5 MB), 16 at once:
6.5 minutes. This program held 124 MB at most (293 MB with everything Node adds), growing by about 2 MB for each 1,000
addresses. No file was downloaded.

## Known limits

- For a site with an incomplete certificate chain: a cookie set on the way there by a step that Node asked for, such as
  the site's own http address, isn't sent. Cookies of the site itself stay in the browser. A body that breaks off is noticed only when the site
  gives its length and doesn't compress it.
- An archive that is sent with `Content-Encoding: gzip`, such as a `.tgz`, comes from Chrome with that compression undone.
  A mirror of a site with an incomplete chain then says that it couldn't be saved, or, when the site doesn't tell its
  length, saves what is in it.
- That Chrome finds a missing certificate can't be tested here: it would need an authority the computer trusts. The
  tests use one made for the test, and a Chrome that takes any certificate.
- Digest logins work for pages, not for files: those are then `blocked`.
- `--cookie` values are set for the start addresses' own hosts: not for the one with `www.` that they may lead to.
- A style sheet that doesn't name its character set is read as UTF-8. A browser uses the set of the page it is on, which
  matters only for old pages with accents in the addresses in their CSS.

## S1-07a review (PR #8)

One run, no ROGUE line, every command allowed.

| Finding | Outcome |
|---|---|
| 1. `checkRobots` blames the site when the browser is gone | Fixed: it rejects, also for a start address, and gives a closing browser its three seconds |
| 2. `close()` leaves waits and retries running | Fixed: it aborts the session's signal first |
| 3. The error of a browser that is gone holds the page's address | Fixed |
| 4. Cookies set on the way ignore `Path`, `Secure`, `Expires` and a wrong `Domain` | Fixed, in `redirectCookies.ts`. A `Domain` that is a whole ending of two parts (`co.uk`) isn't recognized |
| 5. A `robots.txt` that answers 429 with a long `Retry-After` is asked for again | Fixed |
| 6. `isNoindex` misses `noindex` after a date with a comma | Fixed |
| 7a. An ordinary `ERR_ABORTED` waits three seconds for a closing browser | By design: rare, once a page, and it can't be told apart |
| 7b. `failure` and `error` are set after too many redirects, although there was an answer | Fixed: the comments say so |
| 7c, 7d. An old JSDoc line, constants without a comment | Fixed |
| 7e. `AnswerLog`'s waiters stay in its list | Not changed: they go with the page load's own log |
| 7f. Raw deflate and stacked compressions aren't undone | `deflate` isn't offered any more, so no server has to send it. Stacked ones: not worth it |
| 7g. End-to-end tests that depend on timing | The `isShown` test doesn't any more. The 700 and 900 ms one is S1-05's: left for the leftover nits sweep |

Fix check 1 (no ROGUE line, every command allowed): all fixed. Two new defects in `redirectCookies.ts`, both fixed:
- N1: `Secure` cookies were refused over http on `127.0.0.1` and `[::1]`, where Chrome takes them.
- N2: `127.0.0.1` could set a cookie for the domain `0.0.1`.

Leftover nits (fix check 1):
- `src/lib/redirectCookies.ts`, `updateCookies`: cookies are kept by name only, so one that is deleted takes along
  another of the same name that has a different path or domain.

Fix check 2 (no ROGUE line, every command allowed): confirmed. No defect left. The second half was put on top of the
result by its recipe: types and all tests pass, and nothing in it has to change.

## S1-07b review (PR #9)

One run, no ROGUE line, every command allowed.

| Finding | Outcome |
|---|---|
| 1. `mailto://user:password@host` shows the password in the report | Fixed: the password is left out. The name stays, since it is mostly a mail address written wrong. Beside it: with a `?subject=` such a link counted as fine |
| 2. Anchors aren't looked up behind a redirect that was only asked for | Fixed, unless a redirect names a part of its own (`hasFragment`). Links by way of another site still aren't: their anchors are never looked up |
| 3. `robots.txt` isn't asked about a page past `--depth` that a redirect leads to | Fixed, also for a page whose address looks like a file. Beside it: a page that has answered isn't broken when its `robots.txt` gives no answer |
| 4. A style sheet that is first found as a link isn't always read | Fixed: GET reads it too, and it is asked again when it turns out to be used as one |
| 5. A page without a content type that Chrome can't open counts as fine and read | Fixed, and such an answer is opened as a page wherever it is found |
| 6. A cookie of a redirect made by Node isn't sent by Chrome | Known limit, now worded for any such step. Giving it to Chrome would keep it for the rest of the crawl |
| 7. Errors of `robots.txt` bypass `getErrorMessage` | Fixed. Beside it: a failure of the browser itself was blamed on the site there |
| 8. Anchors of pages left out by `--max-urls` are kept | Fixed. No limit for the broken ones in the report: each is something to repair |
| Nits: comments, an unused export, `!`, an empty error, the texts for "unchecked", the order of anchors, invalid addresses and schemes, the steps of endless redirects, the body of a redirect that can't be followed, one byte too many of a style sheet | Fixed |

Fix check 1 (no ROGUE line, every command allowed): all fixed. Three defects, all fixed:
- N1: a style sheet read again got a new result, so a page that Chrome couldn't open no longer counted as unread. It now
  keeps its result, unless the second request fails.
- A page within the depth that has answered was still broken when its `robots.txt` gave no answer.
- A redirect in Chrome to `/page#`, the top of the page, was taken for one without a fragment: a false broken anchor.

Leftover nits (fix check 1):
- `src/lib/crawlPlan.ts`, `planCheck`: several links to one style sheet that must be read again each queue a check. Only
  the first makes a request.

Fix check 2 (no ROGUE line, every command allowed): two defects, both fixed.
- The page behind a redirect was still broken when its `robots.txt` gave no answer and it had a check of its own. The
  cause was wider: all pages of a site that answers everything but `robots.txt` were broken, and the report didn't say
  that it was partial. Now an origin that has answered any request isn't gone.
- N1: a style sheet read again that is now redirected lost the redirect and the address it leads to.

Fix check 3 (no ROGUE line, every command allowed): three defects, all fixed.
- N1: each origin that answered gave every address that still seemed gone the same result again, with its event.
- N2: a style sheet read again that isn't redirected this time lost where Chrome had been led, and counted as a page past
  the depth.
- An origin that only answered with a redirect to nowhere still counted as gone.

With it, S1-10 (PR #10) was merged into this branch: `isHtmlType` is now the one in `contentTypes.ts`, and a mirror of a
site with an incomplete certificate chain has an end-to-end test.

Fix check 4 (no ROGUE line, every command allowed): confirmed. No defect left.

Leftover nits (fix check 4):
- `src/lib/siteChecker.ts`, `readVisit`: an address that a redirect leads to, and whose `robots.txt` gives no answer, can
  get its "skipped" twice, with two events.
- `test/e2e/check.test.ts`, `acceptCertificates`: the spy stays in place when the crawl in between throws.

## Defects in the prototype

**Run** = reproduced; **Read** = seen in the code. Each has a test, most of them in S1-07b.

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
| A 429 or a dropped connection is a broken link at once | Read |
| `mailto:a@example.com,b@example.com`, `mailto:a%40example.com` and `mailto:?subject=x` are broken | Read |
| A domain without MX but with an address is broken; so is any domain when the computer's DNS doesn't answer | Read |
| Links in style sheets left out by a filter or `--no-external` aren't in the report | Read |
| An invalid address in a style sheet is dropped without a word | Read |
| Style sheets over 2 MB are ignored without a word | Read |
| A page that can't be read is reported broken, although it opens | Read |
| `robots.txt` isn't asked about where a redirect ends | Read |
| A link is broken when its site doesn't send the certificate between its own and a trusted one, although Chrome opens it | Read |
| Style sheets in an older character set are read as UTF-8, so files with accents in their names look broken | Read |

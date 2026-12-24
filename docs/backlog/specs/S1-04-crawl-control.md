# S1-04: Crawl control

What decides whether, when and how many requests a crawl makes: `robots.txt`, the wait between two requests to one
site, and the queue of work. Used by S1-05, S1-07 and S1-10. Nothing here opens a network connection itself.

## Kept from the prototype

- Rules for `webspider` apply, or else those for `*`. `Allow`, `Disallow`, `*`, a final `$`, and `Crawl-delay`.
- `--ignore-robots` turns off the rules and the crawl delay. Start addresses are always fetched (the caller's rule).
- `robots.txt` is read once per origin and crawl.
- `--delay` is the shortest time between the starts of two requests to one host name. A longer `Crawl-delay` wins.
- `--concurrency` tasks at once; a task may add more; the crawl ends when nothing is waiting or running.

## Design

| File | What |
|---|---|
| `src/lib/robotsParser.ts` | `parseRobots(text)` gives the rules and crawl delay for us; `isPathAllowed(rules, url)` applies them. Pure functions |
| `src/lib/robotsChecker.ts` | `RobotsChecker`: reads each origin's file once through an injected fetch, follows redirects, decides what a failure means |
| `src/lib/siteDelay.ts` | `SiteDelay`: `wait(url)` resolves when a request to that site may start |
| `src/lib/workQueue.ts` | `WorkQueue`: `add(task, onError)` and `waitUntilIdle()` |
| `src/lib/cancel.ts` | `sleep` and `waitOrCancel`, which end at once when the crawl is cancelled |
| `src/types/robots.ts` | The types callers share |

- **One `AbortSignal` per crawl** goes to all three classes. After it aborts, every waiter is rejected with the signal's
  reason, and no new request starts.
- **The fetch, clock and sleep are injected,** so the tests use no network and no real waiting.

### `robots.txt`

`check(url)` gives `{ isAllowed: true }`, or `{ isAllowed: false }` with `reason: "rule"`, or with
`reason: "unreachable"`, the HTTP `status` (`null` when there was no answer) and an `error` to show.

| Answer | Meaning |
|---|---|
| 2xx | The rules in it |
| 3xx | Followed, up to 5 times, other hosts included; the rules still belong to the origin asked about. A sixth redirect, or one that leads nowhere usable, counts as no file |
| 4xx except 429 | No file: everything is allowed |
| 429, 5xx, any other status, a network failure, a timeout | Unreachable: nothing is allowed. Tried twice, a second apart, so one bad moment doesn't skip a whole site |

Matching follows RFC 9309: groups naming us are merged, the longest matching rule wins, `Allow` wins a tie, and
`/robots.txt` itself is always allowed. Rule and address are compared octet by octet, so it doesn't matter how either is
escaped. After a mismatch the matcher goes back to the latest `*` only, so its time is at most rule length × address
length, and a crafted rule can't stall the crawl. A hostile file of 500 KiB took under a second for a 2,000-character
address.

`error` keeps only the first line of a failed request's message: Playwright puts the request's headers on the lines
below, and `--header` values must not reach a report.

**Where it differs from the RFC, or the RFC leaves a choice:**

| Point | Here | Why |
|---|---|---|
| Reserved characters | `:` and `%3A` are the same everywhere, as the RFC says. `/` and `?` equal `%2F` and `%3F` only in the query | In a path they name different addresses. The RFC's own examples keep `/` as it is |
| Rule length | An escaped octet counts as one; `*` and `$` count | A rule is as specific however it is escaped |
| `Crawl-delay` | Supported, in seconds, decimals allowed. It counts as a rule, so it ends a run of `User-agent` lines. The longest wins when groups are merged | Not in the RFC; kept from the prototype |
| 429 | Unreachable, not "no file" | The site is asking for fewer requests |
| Size | The first 500 KiB, the RFC's minimum. A line cut in two there is dropped | Half of `Disallow: /private` is `Disallow: /` |
| Agent names | The first word, up to a space or `/`, must be exactly `webspider`, in any case | `webspider/1.0` is us; `webspider-pro` and `webspider2` aren't |
| Keeping it | For the whole crawl, even past 24 hours | One set of rules per report |
| Other encodings, misspelt keys | Not guessed | The RFC makes both optional |

### Delay

- Sites are told apart by host name, so `http`, `https` and every port of a host share one delay, as before.
- `setCrawlDelay(url, ms)` raises a site's delay for everything after it: pages, files and link checks.
- Requests to a site start in the order they asked. One that is cancelled doesn't hold up the next.
- Any crawl delay is honoured in full, however long.

### Queue

- Each task ends in exactly one way: it finishes, or its `onError` gets the error. A task still waiting when the crawl
  is cancelled gets the signal's reason, so the caller can record "not attempted".
- `waitUntilIdle()` resolves only after the last `onError` has run. If an `onError` itself throws, `waitUntilIdle()`
  rejects with that error once the rest is done.
- Running tasks aren't killed: they end through the same signal, and `waitUntilIdle()` waits for them.

## How the callers use it

- **The fetch** makes one GET, doesn't follow redirects, doesn't throw on a status, and must have its own timeout. With
  Playwright: `request.get(url, { maxRedirects: 0, failOnStatusCode: false, timeout })`, then `status()`,
  `headers()["location"] ?? null` and `body()`. It should call `siteDelay.wait` first, so that this request counts too.
- **Before a page:** `check(url)` unless it is a start address, then `setCrawlDelay(url, await getCrawlDelayMs(url))`,
  then `wait(url)`. Before any other request: `wait(url)`.
- **S1-07, S1-10:** a page refused as `unreachable` isn't an ordinary skip. With `status: null` the host didn't answer,
  so report the link broken with `error`; otherwise report it skipped and show `error`. Never leave it out.
- **S1-07, S1-10:** say so in the log when a crawl delay is longer than `--delay`, since the crawl then looks slow.
- **S1-05:** the user agent should contain `webspider` in some case, so that site owners can tell which name to use
  (RFC 9309, section 2.2.1).

## Defects in the prototype

**Run** = reproduced; **Read** = seen in the code. Each has a test here, unless the last column says otherwise.

| Defect | How | Test |
|---|---|---|
| Rules for another crawler apply when its name contains "webspider" | Run | |
| A server error, a network failure or a timeout counts as "everything allowed" | Read | |
| Each `*` in a rule multiplies the matching time: six in one rule hung the crawl for minutes on a 150-character address | Run | |
| Rules with accents, lower-case escapes or escaped `*` and `$` never match | Run | |
| `*` and `$` don't count towards a rule's length, so the wrong rule can win | Run | |
| A file with old Mac line endings (CR alone) is read as one line, so its rules are lost | Run | |
| A `Sitemap` line between two `User-agent` lines splits the group, so the first one loses its rules | Run | |
| No size limit | Read | |
| `Crawl-delay` holds for pages only; files and link checks on the same site ignore it | Run | |
| A delay over 24.8 days overflows the timer and becomes no delay | Run | |
| Setting the PC's clock back stalls the crawl by as much | Read | The default clock only moves forward |
| Nothing can be cancelled: waiters sleep on | Read | |
| A failure whose handler takes time can be recorded after the crawl counts as finished | Read | |
| Fetching `robots.txt` doesn't count towards the site's delay | Read | S1-07, which injects the fetch |

## S1-04 review (PR #3)

The first review, of 0534051, found five defects and two nits. All were right and are fixed, each with a test that
failed before.

| # | Finding | Fix |
|---|---|---|
| 1 | A queue limit of 1.5 ran two tasks at once | The limit is rounded down |
| 2 | `waitUntilIdle()` could resolve while a task ran that was added just after the last one ended | It waits again until nothing runs |
| 3 | `RobotsChecker` still gave decisions after a cancel when robots.txt was ignored or already read | It checks the signal just before it answers. `requestFile` needs no check of its own: nothing leaves the class without this one |
| 4 | `SiteDelay.wait()` could resolve when the cancel came just as the wait ended | It checks the signal once more after its turn, also when there was no wait |
| 5 | `Crawl-delay: 1e308` became an endless delay | A delay that isn't finite in milliseconds is ignored, as `Infinity` was. A finite one is still kept in full |
| 6 | An error with CR line ends could keep its headers | The first line ends at a CR or an LF |
| 7 | `/%72obots.txt` wasn't treated as `/robots.txt` | Compared octet by octet, like every rule |

Fix check 1, of 6c58d01, confirmed all seven and found nothing new.

**Leftover nits (fix check 1):**
- `src/lib/siteDelay.ts`, `setCrawlDelay`: it accepts `Infinity` and `NaN`. Only a direct caller could pass one, since
  the parser never gives one.

## Notes

- `sleep` and `waitOrCancel` aren't general helpers for S1-03 to provide: they exist for cancelling a crawl.
- The octet handling in `robotsParser.ts` is private to it: it compares, and never produces an address.

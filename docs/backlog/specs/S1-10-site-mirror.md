# S1-10: Site mirror, the download

Crawls a site, saves its pages and the files they use, and makes the copy work offline. Used by S1-08's command line
(`webspider mirror`, added once S1-08 is merged) and S1-11's app server.

## Kept from the prototype

- Pages are saved as Chrome shows them, after their scripts have run, so pages built by scripts are in the copy.
- The files a page uses are saved wherever they come from, such as fonts and pictures from a CDN. Pages of other sites
  aren't, unless `--span-hosts` is given.
- What a page loads by itself in Chrome (scripts, fonts, pictures set by a script) is saved too, but not its `fetch` and
  `XMLHttpRequest` requests.
- `--depth`, `--concurrency`, `--delay`, `--timeout`, `--wait`, `--max-urls`, `--max-size`, `--include`, `--exclude`,
  `--same-domain`, `--no-parent`, `--span-hosts`, `--accept`, `--reject`, `--no-convert-links`, `--no-host-dirs`,
  `--skip-existing`, `--ignore-robots` and `--block-media`, with their meaning. `--include`, `--exclude`, `--accept` and
  `--reject` hold for pages and files. An address without an extension passes `--accept`.
- Start addresses are always opened, whatever the filters and `robots.txt` say.
- `mirror.json` lists what was saved, what failed and what was skipped.

## Design

`MirrorProcessor` → `SiteMirror` (the crawl) → `MirrorFinisher` (names, links, places). Types are in
`src/types/mirror.ts`.

| File | What |
|---|---|
| `mirrorProcessor.ts` | `MirrorProcessor`: the whole workflow, from the folder check to the finished copy |
| `siteMirror.ts` | `SiteMirror`: the crawl: opens pages level by level, downloads files beside them |
| `mirrorSaver.ts` | `MirrorSaver`: saves one page or file, from Chrome or from the site, and records what came of it |
| `mirrorPlan.ts` | `MirrorPlan`: every address found, what happens to it, and what came of it |
| `mirrorRules.ts` | `MirrorRules`: which addresses a mirror takes, and why not |
| `pageCapture.ts` | `capturePage`: a page's HTML and links, or why Chrome can't give them whole |
| `pageRequests.ts` | `PageRequests`: the files a page loaded by itself, and Chrome's copy of one when it is surely whole |
| `fileDownloader.ts` | `FileDownloader`: one file from the site: is it whole, is it a page, is it too large |
| `downloadStore.ts` | `DownloadStore`: writes downloads to temporary files as they come, within the size limits |
| `mirrorFolder.ts` | `MirrorFolder`: the output folder: whose files are in it, one mirror at a time, nothing outside it |
| `mirrorFinisher.ts` | `MirrorFinisher`: names the files, rewrites the links, puts the files in their places |
| `mirrorTexts.ts` | `convertText`: a page, style sheet or script as it is saved: in UTF-8, its links rewritten |
| `contentTypes.ts` | What a `Content-Type` header says: page, style sheet, script |
| `mirrorManifest.ts` | `buildManifest`, `parseManifest`: `mirror.json` |

Changed in shared files: `PageVisitor.visit` takes an `onOpen` that gets each page before it opens anything;
`HttpAnswer.openBody` can leave the compression as it is, and a body with a broken compression that nobody reads yet no
longer ends the program; `safeFile.ts` exports `replaceFile`, `getErrorCode` and `getErrorHint`.

### What a mirror takes

| | Pages (`<a>`, `<area>`, refresh, frames) | Files a page only links to (`<a href="report.pdf">`) | Files a page uses |
|---|---|---|---|
| `--include`, `--exclude`, `--accept`, `--reject` | yes | yes | yes |
| Only the site's own, unless `--span-hosts` | yes | **yes: changed** | no |
| `--no-parent` | yes | **yes: changed** | no |
| `robots.txt` | yes | **yes: changed** | no, like a browser |
| `--depth` | yes | no | no |

- **Changed:** the prototype took any file a page links to, from any site and past `robots.txt`: a link to somebody
  else's installer downloaded it. What a page only links to now follows the rules for pages. A file of the site's own
  that redirects elsewhere, such as to a storage service, is still taken. All other rules hold for where it leads too, and
  `robots.txt` is asked before each step there.
- **A frame belongs to its page:** it is opened at its page's depth, not one deeper. Otherwise a page at the last level
  has an empty frame offline.
- **What looked like a file but is a page** (`/wiki/Node.js`) is opened as one. What looked like a page but isn't is
  downloaded as a file.
- A start address that leads to the same host with or without `www.` takes that host along, for `--no-parent` too.

### Where a file's bytes come from

| | Source |
|---|---|
| A page | Chrome: the page as shown (`page.content()`) |
| A page Chrome can't give whole: it didn't open, was cut off by its own download, sent the browser on while it was read, or was too busy | One request of our own: the page as the server sent it. The entry's `note` says so and why |
| Pictures (not SVG) and fonts that the page loaded | Chrome's copy, when it is surely whole: status 200, finished, a `Content-Length` of at most 5 MB, no `Content-Encoding`, and exactly that many bytes |
| Everything else: scripts, styles, video, sound, documents, larger pictures | A request of our own, without `Range`, written to disk as it comes |

- What a page uses and links to comes from Chrome. When Chrome couldn't read a page at all, that is missing from the copy,
  and a warning says so (since the sprint's leftover nits sweep).
- Chrome's copy saves the site a second request, and gets pictures that a site only gives to its own pages.
- Not for text: Chrome gives scripts and styles decoded, not the bytes the site sent. Not for video: Chrome asks for it
  in pieces. That was the prototype's known defect: it saved the first piece as the whole video.

**A file is saved whole or not at all.** These are errors, never a short file:

- the connection breaks, also on the second try, or nothing comes for `--timeout`;
- fewer or more bytes than `Content-Length` says;
- a status 206 that isn't the whole file, although no piece was asked for;
- a compression this tool can't undo;
- a body without a length that hasn't ended after 5 minutes: a radio station never does.

A `.gz` or `.tgz` file sent with `Content-Encoding: gzip` keeps its compression: the archive is what the link promises.

### Limits

| Limit | Option | Default |
|---|---|---|
| One file | `maxFileBytes`, `--max-size` | 100 MB (S1-08 sets it) |
| All files together | `maxTotalBytes`, `--max-total-size`, new | 5 GB |
| Addresses. One that redirects and where it leads count as one | `maxUrls`, `--max-urls` | 5,000 |

At the total limit no new page or file is started, and the manifest says `truncated`. A page or style sheet over 20 MB
is saved, but its links aren't rewritten, and its `note` says so: rewriting needs all of it in memory.

### The output folder

- **Which folders:** an empty or new one, or one with a `mirror.json` of ours. Anything else is refused before the crawl
  starts. With `--skip-existing` any folder will do, because nothing in it is replaced. A `mirror.json` that isn't ours
  is always refused.
- **`.webspider-mirror`** in the folder holds the temporary files, and the number of the process that uses it. A second
  mirror into the same folder meanwhile is refused. One left behind by a process that is gone is removed.
- **A second mirror into the same folder brings the copy up to date.** `mirror.json` has the path and SHA-256 of every
  file. A file with both is ours and may be replaced. Any other, also one of ours that somebody edited, stays, and the
  new one is reported as not saved; links to it lead to the live site.
- **Nothing is ever deleted** but our own temporary files. Files of an earlier mirror that the site no longer has stay
  and are listed in `oldFiles`, so that a later run still knows them.
- **An update that is cancelled or fails leaves a finished copy as it was.** An unfinished one is replaced.
- **Everything is prepared first, then moved into place** by renaming. `mirror.json` says `unfinished` from the start of
  a first mirror, and during the renaming, so a computer that is switched off never leaves a copy that looks finished.
- **A file that can't be prepared or moved** isn't linked to: the files that link to it are written again.
- **Links in the folder** (symbolic links, junctions) are never followed: a file whose folder is one isn't saved. The
  output folder itself may be one.

### The end

| How it ended | The folder |
|---|---|
| By itself, limits included | `state: "finished"` |
| Cancelled, the browser gone, or the disk full | What was saved is named, linked and placed; `state: "unfinished"` with `stopReason` and `stopError` |
| Nothing could be started | As it was; a folder made for it is removed |

A cancel during the last phase is too late: the copy is finished in a moment.

## `mirror.json`

Types: `MirrorManifest` in `src/types/mirror.ts`. The prototype's fields stay, but for these:

| Field | Why |
|---|---|
| `outputDir` is gone | The file is in that folder, and its path tells who made the copy |
| `entries` has saved files only, each once. `finalUrl`, `alias` and `baseUrl` are gone, `redirectedFrom` is new | A redirect was listed as a second file. What wasn't saved is in `errors` and `skipped` |
| `entries[].hash`, `oldFiles` | Which files are ours, for the next mirror into the folder |
| `entries[].note` | Such as: the page as the site sent it, and why |
| `state`, `stopReason`, `stopError` | An unfinished copy says so |
| `errors[].result` | "blocked" isn't "failed" |
| `skipped[].reason` is a code, `detail` is for people. `hasMoreSkipped` | Every reason is recorded now, not only `robots.txt` and the size. At most 10,000 are listed |

It holds no user name, password, header, cookie, user agent or path. Addresses are whole, tokens in their query
included, as in a report (S1-03).

## What the callers must do

```ts
const processor = new MirrorProcessor(logger, options, { signal, onEvent });
const { manifest, manifestPath, homePath, isOldCopyKept } = await processor.runMirrorAction();
```

- **S1-08: `MirrorOptions`** wants every setting. The prototype's defaults: depth 5, concurrency 4, delay 100 ms,
  timeout 30 s, 5,000 addresses, `maxFileBytes` 100 MB; new: `maxTotalBytes` 5 GB (`--max-total-size`, read with
  `parseSize`). `accept` and `reject` are lists of single extensions: split `--accept png,jpg` at its commas.
- **S1-08, S1-11: cancel** by aborting the signal, then wait: the copy is still finished. When the browser hadn't
  started yet, it rejects with the signal's reason. `manifest.stopReason` tells how it ended.
- **S1-08, S1-11: `isOldCopyKept`** means that the folder still has the earlier, finished copy: say so. The manifest
  given back is then this run's, and isn't on the disk.
- **S1-08, S1-11: `homePath`** is the file to open first. It is `null` when the start address wasn't saved.
- **S1-11: `result` events** hold whole addresses: don't log them. "ok" is saved, "redirect" leads to another address.
- **S1-11: previewing a copy** serves the paths of its `entries` only, from an address of its own (the plan's security
  rules). A module script or `<use>` of another file works there, not from disk (S1-09's known limits).
- **S1-14, for the docs:** a mirror made with a login, cookies or a browser profile holds what that person can see. Keep
  and share it like those pages. It holds nothing about the login itself, but pages can have private data in them, such
  as a name, or tokens in forms and links. Filters such as `--include` hold for pictures and styles too.

## Known limits

- A page's scripts run again when the copy is opened. One that builds a part of the page can build it twice, and what it
  fetches with `fetch` isn't in the copy. Addresses inside scripts aren't changed.
- Video in pieces that a script puts together (HLS, DASH) isn't saved.
- What only Chrome's own view of the page has is lost: open shadow roots, canvas drawings, text typed into fields.
- When a site doesn't say how long a file is and closes the connection to end it, a connection that broke looks the
  same.
- Our own requests have no `Referer`. A site that wants one refuses scripts, styles or video to them: these are then
  `blocked`. Pictures and fonts come from Chrome.
- The texts are on the disk twice until the end, so that they can be written again when a file they link to fails.
- A program that ends in the moment between making its work folder and writing its number in it leaves a folder that the
  next mirror refuses, and names: it can't be told from that of a mirror that has just started.
- Two mirrors that clean up the same left-behind work folder in the same moment aren't kept apart.
- Which of two links finds a file first can differ from run to run, and with it the character set a script without one
  is read in, when pages in different ones use it.

## Tests and measurements

Unit tests per module. End to end (`test/e2e/mirror.test.ts`, `mirrorAgain.test.ts`): the copy is opened from disk in
Chrome with the network off: pages, pictures, styles from another site, a frame, old character sets and links, and the
video is compared byte by byte. Also XHTML, a page cut off by its own download, a login, the limits, a second mirror
into the same folder, a cancel, a full disk (an injected writer), a browser that is gone, and a junction in the folder.

A page with 300 pictures of 1 MB and two files of 600 MB took 12 seconds. The program's memory grew by 82 MB at most.

## Defects in the prototype

**Run** = reproduced; **Read** = seen in the code. Each has a test here.

| Defect | How |
|---|---|
| Video sent in pieces is saved as its first piece only | Run |
| Files are held in memory whole, and all that a page loaded at once | Read |
| A script or style sheet in an older character set is saved from Chrome's decoded copy or as it came, though its page is now UTF-8 | Read |
| Files a page only links to are downloaded from any site, and past `robots.txt` and `--no-parent` | Read |
| Existing files in the folder are overwritten, whoever made them | Read |
| A link or junction in the folder leads files out of it | Read |
| A failed or cancelled mirror leaves files without a manifest, or none of the links working | Read |
| Two mirrors into one folder at the same time mix | Read |
| A site can fill the disk: only single files have a limit | Read |
| A page cut off by its own download isn't saved, or without its end | Read |
| A frame on a page at the last level isn't saved | Read |
| `--no-parent` and the site's own host don't follow a start address to `www.` | Read |
| `robots.txt` isn't asked about where a redirect ends | Read |
| A site that turns the tool away counts as an error like any other | Read |
| A redirect and its target are listed as two files | Read |
| Most reasons for leaving something out aren't in the manifest | Read |
| `mirror.json` holds the full path of the folder | Read |

## S1-10 review (PR #10)

The first review, of 1fbdef4, found nine defects, two smaller points and three nits. The fixes have tests, but for the lost
file in 2 (a race) and the first two nits.

| # | Finding | Outcome |
|---|---|---|
| 1 | XHTML from Chrome is read as windows-1252 | Fixed. Beside it: XHTML from the site that names no character set |
| 2 | Where a linked file, or a page saved from the site, is redirected to passes `robots.txt` and the filters | Fixed, for each step. Beside it: pictures from Chrome's copy; a file that a page starts to use while `robots.txt` is asked was lost |
| 3 | A page sent as a download is a file after a redirect, and has no note | Fixed |
| 4 | A file that can't be prepared or moved leaves links, redirects and `homePath` to it | Fixed. Beside it: files that needed no more room were left out too when the disk was full |
| 5 | `--max-urls` counts a redirect and its target | Fixed: they count as one. Not "none for the redirect", as suggested: a site with endless redirects would have no limit |
| 6 | A file saved from a redirect is downloaded again | Fixed |
| 7 | A disk error can put the full path into `mirror.json` | Fixed, for both looks at a file's place |
| 8 | Files a page loaded after the size limit are `stopped` | Fixed |
| 9 | A 206 in chunks isn't checked against its range | Fixed. Beside it: one with a shorter `Content-Length` |
| 10 | More than 10,000 skipped addresses can be listed | Fixed, in the manifest itself |
| 11 | A crash leaves a work folder without an owner, or a temporary `mirror.json` in the copy | The second is fixed. The first is a known limit: taking the folder over could let two mirrors in |
| Nits | "Saved 0 pages" when the old copy stays; the note on large scripts; a redirect target's depth | Fixed |

Fix check 1, of 29dda60, found two defects, and fix check 2, of 9b40607, one. Fixed with tests: a page saved as the site
sent it, from where a redirect led, got no turn in Chrome when a link to it came later, or was still listed as a file when a
page used it before; and a disk that failed while files were written again left a manifest that said "finished".

Leftover nits: `mirrorPlan.ts`, `getTarget`: a page that waits keeps its turn when a shorter way to it is found (fix check
1). `mirrorProcessor.ts`: a disk error isn't logged when `mirror.json` can't be written either (fix check 2).
`mirrorPlan.ts`, `settle`: a file's `result` event isn't sent again when the file turns out to be a page: only `mirror.json` says
so. That was so before for a page that Chrome shows later (fix check 3). `mirror.test.ts`: `redirectedFrom` isn't checked for a
page sent as a download (fix check 3).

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
| `mirrorPlan.ts` | `MirrorPlan`: every address found, what happens to it, and what came of it |
| `mirrorRules.ts` | `MirrorRules`: which addresses a mirror takes, and why not |
| `pageCapture.ts` | `capturePage`: a page's HTML and links, or why Chrome can't give them whole |
| `pageRequests.ts` | `PageRequests`: the files a page loaded by itself, and Chrome's copy of one when it is surely whole |
| `fileDownloader.ts` | `FileDownloader`: one file from the site: is it whole, is it a page, is it too large |
| `downloadStore.ts` | `DownloadStore`: writes downloads to temporary files as they come, within the size limits |
| `mirrorFolder.ts` | `MirrorFolder`: the output folder: whose files are in it, one mirror at a time, nothing outside it |
| `mirrorFinisher.ts` | `MirrorFinisher`: names the files, rewrites the links, puts the files in their places |
| `mirrorManifest.ts` | `buildManifest`, `parseManifest`: `mirror.json` |

Changed in shared files: `PageVisitor.visit` takes an `onOpen` that gets each page before it opens anything;
`HttpAnswer.openBody` can leave the compression as it is; `safeFile.ts` exports `replaceFile` and `describeFailure`.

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
  that redirects elsewhere, such as to a storage service, is still taken.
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
| Addresses | `maxUrls`, `--max-urls` | 5,000 |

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
- **Links in the folder** (symbolic links, junctions) are never followed: a file whose folder is one isn't saved. The
  output folder itself may be one.

### The end

| How it ended | The folder |
|---|---|
| By itself, limits included | `state: "finished"` |
| Cancelled, the browser gone, or the disk full | What was saved is named, linked and placed; `state: "unfinished"` with `stopReason` and `stopError` |
| Nothing could be started | As it was; a folder made for it is removed |

A cancel during the last phase is too late: the copy is finished in a moment.

## Tests

Unit tests per module. End to end: mirror the fixture site, then open the copy from disk in Chrome with the network off.

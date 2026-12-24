# S1-09: Mirror links

Turns downloaded pages into a copy that works offline: which file each address gets, and the links in HTML and CSS
rewritten to those files. Pure functions: nothing here opens a connection, a browser or a file. S1-10 calls them.

## Kept from the prototype

- A folder per host, `<host>` or `<host>_<port>`, unless `--no-host-dirs` is given.
- `/` and `/docs/` are saved as `index.html` in their folder, `/about` as `about.html`, `/page.php` as `page.php.html`.
  A query becomes a short code: `/list?page=2` is `list__q-<code>.html`.
- A file without an ending gets one from its content type.
- A link to a saved file becomes a relative path with its `#fragment`. A link to anything else becomes a full address,
  so it still works online.
- Scripts aren't changed.

## Design

| File | What |
|---|---|
| `src/types/mirror.ts` | `SavedFile`, `RewriteContext`, `RewriteResult` |
| `src/lib/fileNames.ts` | `cleanName`, `shortenName`, `getNameKey`: one name that works on every system |
| `src/lib/fileEndings.ts` | `splitEnding(name, contentType)`: the ending that makes a browser open the file properly |
| `src/lib/localPaths.ts` | `assignLocalPaths(files, options)`: a path for every address. `getRelativeAddress(from, to)` |
| `src/lib/charset.ts` | `decodeText(bytes, options)`, `encodeText(text)` |
| `src/lib/htmlTags.ts` | `readTags(html)`: the tags of a page and where they are, found with `parse5` |
| `src/lib/linkTarget.ts` | `getNewAddress(raw, base, context)`: what a link becomes. Used for HTML and CSS |
| `src/lib/htmlRewriter.ts` | `rewriteHtml(html, context)` |
| `src/lib/cssRewriter.ts` | `rewriteCss(css, context)` |
| `src/lib/textEdits.ts` | `applyEdits(text, edits)` |

`decodePercent` of `url.ts` (S1-03) is now exported.

### When: after all downloads

**S1-10 names and rewrites the files at the end, not as it goes.** Only then is it known which files were saved: before
that, a link to a page still in the queue can't be told from one that will never be saved. It also makes the names
independent of the order in which downloads happen to finish, which differs from run to run.

`assignLocalPaths` therefore takes the whole list. After it, `rewriteHtml` and `rewriteCss` work on one file at a time,
in any order.

### Local file names

`assignLocalPaths` returns a `Map` from key (`getUrlKey`) to a path with `/` between names, relative to the output
folder. The same set of files gives the same names, in whatever order they are listed.

| Rule | Example |
|---|---|
| A name is percent-decoded and put in Unicode form NFC. Bytes that aren't UTF-8 become `_` | `/caf%C3%A9` → `café.html` |
| `<>:"/\|?*`, `\`, control characters, and invisible ones such as those that reverse text become `_` | `/a%2f..%2fb` → `a_.._b` |
| Dots and spaces at the end go; an empty name is `_` | `/a./b` → `a/b.html` |
| Windows device names (`CON`, `NUL.txt`, `COM1`, `CONIN$`) get `_` in front | `/nul.txt` → `_nul.txt` |
| `~` before a digit becomes `_`: `LONGNA~1.HTM` is also Windows' short name for another file | `/LONGNA~1.HTM` → `LONGNA_1.HTM` |
| A folder's name over 100 bytes (the host's over 70) is cut and gets a code, and a file's over 88: 12 bytes stay free for a code it may need later | `<first part>-<code>` |
| A path over 178 bytes loses its folders: `<host>/_long/<name>-<code>`. With those 12 no path is over 190 | Leaves 69 characters for the output folder within Windows' 260 |
| The ending must suit the content type, or the type's own is added | `/photo.jpg` sent as WebP → `photo.jpg.webp` |
| For a type that says nothing (`application/octet-stream`, `text/plain`, unknown), the address's ending stays, unless a browser would run the file as a page or Windows would read it by itself | `/x.html` as plain text → `x.html.txt`; `x.scf` → `x.scf.bin` |

**Two addresses never share a file.** Paths are compared without letter case and in one Unicode form. When two want the
same one, the address that sorts first gets it, and each other gets a code made from its own address:
`about-1f3c9a2b.html`. The same goes for a file that wants the name of a folder (`/a.html` and `/a.html/b`): the file
gets the code. `reservedNames` keeps names in the output folder itself free, such as `mirror.json`.

### Links in HTML

`parse5` finds the tags and their positions, and the changes are made in the original text. Nothing is written back by
`parse5`, so everything that isn't a link stays as it is, byte for byte: the doctype, spaces, comments, scripts,
entities and mistakes in the markup.

| The four points of S1-02 | Here |
|---|---|
| The doctype is shortened | Never touched |
| `<noscript>` is plain text | Read as a page without scripts would be, and rewritten in place |
| `<template>` contents are elsewhere in the tree | Tags are taken as they are read, wherever they end up. So are those `parse5` drops but Chrome keeps, such as an image in a `<select>` |
| Deep nesting overflows the stack | The tree isn't walked at all. `srcdoc` in `srcdoc` stops after 5 levels |

"Rewritten" = a relative path when the target was saved, otherwise a full address.

| Where | What happens |
|---|---|
| `href` of `<a>`, `<area>`, `<link>` | Rewritten |
| `src` of `<img>`, `<script>`, `<iframe>`, `<frame>`, `<source>`, `<video>`, `<audio>`, `<track>`, `<embed>`, `<input>`; `poster`, `<object data>`, `background`, `cite`, `longdesc` | Rewritten |
| `srcset`, `imagesrcset` | Each address rewritten, sizes kept |
| `style`, and `<style>` when it is CSS | Its links rewritten (`css.ts`). A `<style>` in SVG with a changed link is written anew: the CSS means the same, but HTML comments and CDATA marks in it go |
| `<meta http-equiv="refresh">` | Rewritten, the seconds kept |
| `<iframe srcdoc>` | Its page is rewritten the same way, with this page's base |
| SVG and MathML: `href`, `xlink:href`; `url()` in `fill`, `mask`, `filter` and the like, on the `<svg>` itself too | Rewritten. `#icon` always means this page |
| Tags in SVG that only have the name of an HTML one, such as `<form>` | Only the row above applies, and `style` |
| `<link rel="preload">`, `prefetch`, `modulepreload`, `dns-prefetch`, `preconnect` | Like other `<link>`s |
| `<link rel="canonical">` | A full address: it says where the page came from |
| `action`, `formaction` | A full address, even when the target was saved: a form needs its server. Empty, or a `<form>` without `action`: the page's own address, whatever `<base>` says, as online. In a `srcdoc` those stay: no site gets them online either |
| A link to this page itself with a fragment | `#fragment` only |
| Other empty addresses, `data:`, `mailto:`, `javascript:` and other schemes, invalid ones, full addresses of files that weren't saved | As they are |
| `<base>` | Used to read the links, without any user name and password in it. Then its `href` is removed, or the new paths would start from there. `target` stays. One in a `<frameset>` doesn't count |
| `<meta http-equiv="Content-Security-Policy">` | The tag is removed: `'self'` doesn't cover files, and changed styles no longer match its hashes |
| `integrity`, `crossorigin` and `charset` of a `<link>` or `<script>` that leads to a saved file | Removed: Chrome refuses files from disk with either of the first two, and saved text is UTF-8 |
| `crossorigin` of `<img>`, `<image>` (in SVG too), `<video>`, `<audio>` | Removed, for the same reason. The online ones load without it too |
| `ping`; `csp` of `<iframe>` | Removed: reports clicks to the site; blocks the saved page |
| A second attribute with the name of a removed one | Gets `-duplicate` after its name, or browsers would use it instead |
| Character set labels | Say `utf-8` |

### Character sets

`decodeText` follows the browser: byte order mark, then the HTTP header, then the label in the text, then the caller's
`fallbackCharset`, then windows-1252 for a page and UTF-8 for the rest. The label is `<meta charset>`, `<meta
http-equiv="content-type">` or the XML declaration in the first 1,024 bytes or the head, or CSS's `@charset`. A label
Node doesn't know is passed over. In a header or a `<meta>`, a label in quotes is all that is between them, and spaces
around it don't matter. In an XML declaration or `@charset`, one with spaces doesn't count.

Saved text is always UTF-8. `rewriteHtml` and `rewriteCss` change the labels, and `encodeText` puts a byte order mark
in front when the text isn't plain ASCII. The mark counts before any label, so a page without a label, or a script, is
read properly from disk too.

### Tests

Unit tests per module, a test of over 300 hostile addresses against the rules above, and end-to-end tests: a rewritten
site is written to disk and opened in Chrome with the network off, and `decodeText` picks the same character set as
Chrome for 25 pages and 5 style sheets.

**Also tried by hand:** 300,000 random pieces of broken HTML, before and after rewriting, read by Chrome. The page was
the same but for its links, and those compared led to the right place. The differences left (about 1 in 14,000 without
`<select>`) were in markup no real page has, such as a `<title>` inside a `<select>`, or a CDATA section that isn't
closed, and in `<noscript>`, which the comparison read without scripts. A page of 5 MB with 180,000 links
takes about 3 seconds.

## What the callers must do

**S1-10:**

- Save downloads under names of its own first. At the end call `assignLocalPaths` once with all of them, then rename,
  rewrite, and write the manifest. Do this after a cancelled crawl too, so that what is there works.
- `key` is `getUrlKey` of the **final** address. Then give every address that redirected there the same path:
  `paths.set(oldKey, path)`.
- `contentType` decides the ending. For a file loaded as a style sheet pass `text/css` whatever the server said, and for
  one shown as a page `text/html`: Chrome refuses a style sheet from disk that doesn't end in `.css`.
- Pass `reservedNames: ["mirror.json"]`, or whatever it writes in the output folder. Use `resolveInside` all the same.
- **HTML from `page.content()`** is text already. HTML and CSS from a response go through `decodeText`.
- **Scripts too:** a script without a character set of its own is read in its page's, which is UTF-8 from now on. Decode
  scripts and CSS with their page's `document.characterSet` as `fallbackCharset`, or for a script with a `charset`
  attribute that instead: the header still counts first. Save them with `encodeText`. Everything else is saved as it
  came.
- `url` in the context is the file's final address, not `extractPage`'s `baseUrl`: `<base>` is read here.
- `--no-convert-links`: don't rewrite, but do use `encodeText`. The mark then outranks the old label.
- `--skip-existing`: the names are only known at the end, so compare then.
- `linkCount` is the number of links that now lead to a saved file.

**S1-11:** a page from disk can't use everything (below). Previewed from a server, it can.

## Known limits

- **From disk, Chrome blocks** module scripts (`type="module"`), `<use href="file.svg#icon">` from another file, video
  captions and CSS masks. Tried in Chrome 158. The files are saved and linked; they work from any web server.
- Addresses inside scripts, JSON, import maps, `data-src` and SVG files of their own aren't rewritten.
- A page in an older character set can have non-ASCII text in a link's query. A browser sends that in the page's own
  set; this tool reads it as UTF-8, so such a link may stay online.
- When two addresses want one name, which gets the plain one can change when the crawl finds other files.
- Chrome guesses the character set of a long page without any label from its text. Here such a page is windows-1252.
- Forms filled in offline need the site: they are sent there, as online.

## Defects in the prototype

**Run** = reproduced; **Read** = seen in the code. Each has a test here.

| Defect | How |
|---|---|
| `srcset` with commas in its addresses is cut into broken links | Run |
| Rewritten CSS keeps its old integrity hash. Chrome refuses any file from disk with one, changed or not | Run |
| `crossorigin` on scripts, styles and images makes Chrome refuse them from disk | Run |
| Pages in older character sets are saved as UTF-8 but labelled as the old one | Run |
| A Content-Security-Policy in the page blocks its own files offline | Run |
| Names depend on which download finishes first | Run |
| `/a.html` and `/a.html/b` want a file and a folder of the same name, so one can't be saved | Run |
| Names that differ only in Unicode form share a file on macOS | Run |
| `COM¹`, `CONIN$` and `NUL .txt` are device names too | Run |
| Long folders make paths Windows can't open | Run |
| An image sent with another type than its ending, or plain text at an address ending in `.html`, opens wrongly | Run |
| A site's own `mirror.json` is overwritten with `--no-host-dirs` | Run |
| `<base href="/">` with `<a href="#part">`: the link stays on the page, although it leads to the home page | Run |
| Removing `<base>` loses its `target` | Run |
| Links in `srcdoc`, `formaction` and `<noscript>` in the head aren't handled | Run |
| `rel="canonical"` is turned into a local path | Run |
| A password in a page's address goes into its saved links | Run |
| The old doctype becomes `<!DOCTYPE html>`, which can change how the page looks | Run |
| `LONGNA~1.HTM` can be the short name Windows gave another file, which is then overwritten | Read |
| Everything is written back by the HTML library, which changes markup that has nothing to do with links | Run |

## S1-09 review (PR #7)

The first review, of 5c843bd, found five defects and nine nits. The defects were right and are fixed, each with tests
that failed before. For 3, 4, 5 and the SVG `<image>`, the cases beside them were tried in Chrome as well.

| # | Finding | Outcome |
|---|---|---|
| 1 | `fill`, `filter` and the like on the `<svg>` tag itself aren't rewritten | Fixed, also for an `<svg>` in a `<foreignObject>`. Beside it: `crossorigin` on an SVG `<image>` stayed, and Chrome refused the picture from disk |
| 2 | A user name and password in `<base>` go into the links | Fixed, for `srcdoc`, refreshes, forms and canonical links too |
| 3 | A form with an empty address, `#` or none is sent to the file on disk | Fixed. Chrome sends an empty or missing one to the page, but `#` to the `<base>`, so these differ from the suggestion. In a `srcdoc` an empty one stays |
| 4 | A label with spaces inside its quotes is missed in a header and a `<meta>` | Fixed. Beside it: a label with more than a character set in the quotes was accepted |
| 5 | `@charset` with spaces inside its quotes is accepted | Fixed. Beside it: the same in an XML declaration, and one whose quotes don't match |
| 6 | Nit: a `<base>` in a `<frameset>` counts | Fixed |
| 7 | Nit: forms and frames in SVG are changed | Fixed, for the other tags that only share a name too. Beside it: a link of an SVG `<a>` was counted twice |
| 8 | Nit: a rewritten `<style>` in SVG loses comments and CDATA marks | By design, now written down: the CSS means the same, and keeping them needs a second map of places in decoded text |
| 9 | Nit: `.webmanifest` isn't kept for a type that says nothing | Fixed |
| 10 | Nit: looking for a label reads the whole file | Fixed for CSS: 1,024 bytes. Not for a page: it is about an eighth of the time rewriting it takes, and stopping `parse5` halfway needs more of its internal parts |
| 11 | Nit: no option for a script's `charset` | The spec was unclear: it goes in `fallbackCharset` |
| 12 | Nit: names and paths are cut before the lengths in the spec | The spec and the comments now give the real lengths |
| 13 | Nit: `find…` functions that never return null, and comments | Fixed |
| 14 | Nit: a failed offline test leaves the shared browser offline | Fixed |

**Fix check 1,** of e04c7fe: all fourteen are settled. What it found:

| Finding | Outcome |
|---|---|
| N1. `<form action=>` becomes `<form action="…"=>`: `parse5` ends an attribute without a value before its `=` | Fixed where the places are read, so `<meta charset=>` and removed attributes are right too |
| N2. `<image>` in HTML, an old name of `<img>`, keeps its `crossorigin` | Fixed |

Leftover nits (fix check 1):

- The row on tags in SVG that only have the name of an HTML one isn't true of `<link>` there: `rel="canonical"`,
  `integrity`, `crossorigin` and `charset` are handled as in HTML (`src/lib/htmlRewriter.ts`, `getNewValues`, `getNewLink`).
  Browsers ignore such a `<link>`.
- The end-to-end test of `@charset` doesn't close its page when it fails (`test/e2e/mirrorLinks.test.ts`).

**Fix check 2,** of ccbc8fa: N1 and N2 are fixed, and nothing new was found. The two nits above stay.

Leftover nits (fix check 2):

- `<img crossorigin crossorigin=>` becomes `<img  crossorigin-duplicate=>`: valid, and browsers ignore the name, but the
  duplicate's `=` stays (`src/lib/htmlRewriter.ts`, `getAttributeEdits`).

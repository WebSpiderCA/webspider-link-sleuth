# S1-03: Shared helpers

Small functions the later parts share: addresses, address filters, CSS links, formatting, escaping, redaction, error
text, console output and safe paths. Nothing here opens a connection or writes a file.

## Modules

One file per area, no catch-all. All but `paths.ts` import nothing from Node, so the app's screens (S1-12) can use them.
A function used by one part only isn't here: that part writes it.

| File | Function | Contract | Used by |
|---|---|---|---|
| `url.ts` | `parseHttpUrl(raw, base?)` | The address as Node's `URL` parser reads it, or `null` when it is invalid or not `http`/`https` | S1-05, 07 to 11 |
| | `getUrlKey(url)` | The text that identifies a page (below). Never holds a user name or password, so it is also what reports show | S1-06, 07, 09, 10 |
| | `isSameSite(url, startUrls, includeSubdomains)` | Whether it belongs to the site being checked (below) | S1-07, 10 |
| | `isUnderStartFolder(url, startUrls)` | The `--no-parent` rule (below) | S1-10 |
| | `getUrlExtension(url)` | The file extension in lower case without its dot, or `""` | S1-07, 09, 10 |
| | `isAssetUrl(url)` | Whether the extension is a file rather than a page | S1-07, 10 |
| | `decodeFragment(url)` | The fragment as a browser decodes it, without `#`. Never throws | S1-07 |
| | `hasFragmentTarget(url, targets)` | Whether the fragment leads somewhere, given the page's ids and anchor names | S1-07 |
| | `getSafeHref(raw)` | An address safe to put in a report's `href` (`http`, `https` or `mailto`, no user name or password), or `null` | S1-06, 12 |
| `urlFilter.ts` | `compileUrlFilter(include, exclude)` | A function that says whether an address passes `--include` and `--exclude`. Throws on a bad pattern, so call it before the crawl | S1-07, 08, 10, 11 |
| `css.ts` | `findCssLinks(css)` | Every link, in order: its decoded `url`, whether it is an `import`, and where it is | S1-07, 10 |
| | `replaceCssLinks(css, getReplacement)` | The CSS with some links replaced. `null` keeps a link as it is | S1-09 |
| `format.ts` | `formatBytes(bytes)`, `formatDuration(ms)` | Text to show, such as `1.50 MB` and `2m 0s` | S1-06, 08, 10, 12 |
| | `parseSize(text)` | `100m`, `1.5 GB` or `1024` in bytes. Throws on anything else | S1-08, 11 |
| | `toSingleLine(text)` | One line: no line breaks, control characters or terminal colours | S1-06, 07 |
| | `shortenText(text, maxLength)` | At most that long, ending in `…` when cut | S1-06, 07, 12 |
| `escape.ts` | `escapeHtml(text)` | For HTML text and for attribute values in quotes | S1-06, 11, 12 |
| | `escapeXml(text)` | The same for XML, with characters XML forbids replaced | S1-06 |
| | `toScriptJson(value)` | JSON that can stand inside a `<script>` element | S1-06, 11 |
| | `escapeCsvField(value)` | One CSV field, quoted when needed, that no spreadsheet runs as a formula | S1-06 |
| `redact.ts` | `redactText(text)` | Free text with the secrets in it replaced by `<SECRET>` | S1-07, 08, 10, 11, `errors.ts`, `logger.ts` |
| | `redactValue(value)` | A copy of a config or other plain data with its secrets replaced | S1-07, 08, 10, 11 |
| `errors.ts` | `getErrorMessage(err)` | One short, redacted line for a report or the log. Never empty | S1-05, 07 to 11 |
| `logger.ts` | `createLogger({ verbose, quiet })` | Console output: `info`, `debug`, `warn`, `error`. Each call is one redacted line | S1-08; the type in S1-05, 07, 09, 10 |
| `paths.ts` | `resolveInside(root, relPath)` | The absolute path, or an error when it would leave `root` | S1-09, 10, 11 |
| | `getRunFolderName(mode, startUrl, now)` | `check-example.com-20260102-030405` | S1-08, 11 |
| `typeGuards.ts` | `isRecord(value)` | Whether unknown data is an object with named fields | S1-08, 11, 12, `redact.ts` |

`src/types/logger.ts` holds the `Logger` type.

**Left to the part that needs it:** local file names, their extensions by content type, and relative links (S1-09, whose
plan row they are in); the checks of a report's and a mirror's shape (S1-06 and S1-10, which define them); `sleep`
(S1-04 has one that can be cancelled).

## Addresses

Read by Node's built-in `URL`, the same WHATWG parser browsers use, and compared as it writes them.

| | Same page? |
|---|---|
| Fragment, user name and password, empty query (`/a?` and `/a`) | Same: not part of the key |
| Letter case of the scheme and host, default port, `..` and `.`, no path and `/`, `é` and `%C3%A9`, international host names and their `xn--` form | Same: the parser writes both alike |
| Trailing slash, letter case of the path, order of the query, `http` and `https`, with and without `www.`, `%7E` and `~`, `%2f` and `%2F` | Different: a server may answer each differently. The cost is a page checked twice, never one missed |

**Same site** = the same host name as a start address, whatever the scheme and port, as the prototype and wget do. With
`--same-domain`, also every host below it: `docs.example.com` for `example.com`, never the reverse.

**`--no-parent`:** an address on a start address's host must be in that start address's folder (`/guide/` for both
`/guide/` and `/guide/intro.html`). With several on one host, in any of their folders. Hosts with no start address
aren't limited, as in wget.

**Fragments** follow the HTML standard: an id is matched as written, then percent-decoded. An empty fragment and `top`
always work, and what follows `:~:` (a link to some text) isn't part of the name.

**Filter patterns:** `re:` starts a JavaScript regular expression. Otherwise `*` is any text, `?` one character, and
upper and lower case are equal; without either, the pattern may be anywhere in the address. Patterns are tried on the
page's key and on its path with the query.

## CSS links

A small scanner that follows the CSS Syntax standard's rules for tokens, going forward only, so its time grows with the
length of the CSS whatever is in it. `replaceCssLinks` works from `findCssLinks`' positions, so they can't disagree, and
everything outside a replaced link is copied as it is.

| Found | Not found |
|---|---|
| `url(a.png)`, `url("a.png")`, `url('a.png')`, any letter case, escapes included | Text in comments and strings (`content: "url(x)"`) |
| `@import "a.css"` and `@import url(a.css)`, comments between them included | Other names ending in it (`my-url(x)`) |
| Strings in `image-set("a.png" 1x)` | `url()` that browsers discard: a space, quote or `(` in an unquoted one, or a string broken by a line end |
| | `@namespace` addresses: names, never fetched |
| | Empty links, `#fragment` links into the page itself, `data:` addresses |

- `url` is decoded, so `a\(1\).png` is `a(1).png`. Resolve it with `parseHttpUrl`, which refuses other schemes.
- A replacement is always written as a quoted, escaped string: brackets, quotes, backslashes and line breaks can't end
  it, and `<` is escaped so that a file name can't close a `<style>` element.
- **Checked against Chrome** on 60,000 random pieces of CSS: every link Chrome read, this found, and after a replacement
  Chrome read the new address in each place.
- **Known limit:** an `@import` after other rules is found, though browsers ignore it there.

## Escaping and redaction

- **CSV:** `'` goes before `=`, `+`, `-`, `@` and their full-width forms, at the start of a field and after a `;`, tab
  or line break inside it, since a spreadsheet set to another separator splits there. Spaces and quotes before one don't
  hide it.
  Numbers aren't changed.
- **`toScriptJson`** escapes `<`, `>`, `&` and the two line separators. Read it with `JSON.parse` from a
  `<script type="application/json">`: as a script's own code, a `__proto__` field would set the prototype.
- **What is a secret:** the user name and password in an address; anything named like a password, token, key, cookie,
  signature, session or credential, whether a header, a query parameter or a config field; every `--header` value,
  whatever the header's name; `Bearer` and `Basic` tokens.
- **Text errs towards hiding too much.** After `cookie:`, `x-api-key:` or `password = ` (with a space) the rest of the
  line goes. Write `url=…`, not `key=…`, in log lines.
- **Known limit:** a `Bearer` or `Basic` token on its own, under 16 characters, without a digit and all in one case,
  looks like a word and stays: `basic authentication` must too.
- **Reports keep query strings,** tokens included: the address is what the report is about. Only logs and error text
  hide them.
- **An error message** loses Playwright's call log (which lists request headers) and its `page.goto:` start.

## What the callers must do

- **S1-07, S1-10:** keys have no user name or password, so take them from the start address and give them to the browser
  as its HTTP login (S1-05). Show `getUrlKey(url)`, never `url.href`, and pass raw link text that isn't an address
  through `redactText`.
- **S1-07, S1-10:** report options are picked one by one. Never include `--header` or `--cookie` values.
- **S1-07, S1-10:** treat a CSS link with `isImport` as CSS whatever its extension.
- **S1-05, S1-09:** both need to split `srcset`. S1-05 comes first, so it should write that as its own module, with the
  defect the plan lists under S1-09.
- **S1-08:** `parseArgs` errors and "invalid header" messages mustn't repeat the value. Log a stack one line at a time.
- **S1-11:** `resolveInside` compares names only: it doesn't follow links on the disk.

## Defects in the prototype

**Run** = reproduced; **Read** = seen in the code. Each has a test here.

| Defect | How |
|---|---|
| Text that starts a formula isn't neutralised in `urls.csv`, nor one after a `;` | Run |
| Brackets, quotes and spaces in a file name break the rewritten `url()` | Run |
| Redaction misses `Authorization` headers, cookies, and user names and passwords in addresses | Run |
| Error text shows the request's headers from Playwright's call log, and terminal colour codes | Run |
| 119.6 seconds is `1m 60s`, 59.96 is `60.0s`, 999.6 ms is `1000ms`; 1,048,575 bytes is `1024 KB` | Run |
| Escaped, commented and `image-set` CSS links are missed or cut short; `my-url(…)`, strings and `@namespace` are taken for links | Run |
| Crafted CSS (`url(a` over and over) takes time that grows with its square: a second for 100 KB, minutes for 1 MB | Run |
| A filter with several `*` takes minutes on a long address: four hung the crawl on 1,500 characters | Run |
| An empty `--exclude` pattern skips the whole site | Run |
| `re:(` stops the run with an error that doesn't say which option is wrong | Run |
| `*://host/*.pdf` doesn't match a link to `a.pdf#page=2` | Run |
| `--no-parent` with two start addresses lets the second one's folder apply to the first one's site | Run |
| Anchors: `#a%20b` for an id written `a%20b`, one badly encoded character, and links to text (`#:~:text=`) are reported broken | Run |
| `/a?` and `/a` are checked and reported as two pages | Run |
| Nothing can be saved when the output folder is a whole drive (`D:\`) | Run |
| Control characters go into the sitemap, which makes it invalid XML | Run |
| An error without a message, such as a refused connection, is reported with no reason | Run |
| Page text in a log line can start a new line or send commands to the terminal | Read |

## S1-03 review (PR #4)

One run, no ROGUE line, every command allowed.

| Finding | Outcome |
|---|---|
| 1. `password = x`, `?token= x` and `Authorization=Bearer x` aren't redacted | Fixed: with a space after the `=`, the rest of the line goes; right after it, `Bearer` and `Basic` count as part of the value |
| 2. `Basic` and `Bearer` tokens under 16 characters stay | Fixed: a digit or mixed upper and lower case makes a shorter one a token too |
| 3. `;"=1+1` still gives a cell that starts a formula | Fixed: quotes and spaces before the formula are looked past |
| 4. The call log stays after a colour code over 9 characters | Fixed: any number of colour codes and spaces |
| 5. `decodeFragment` keeps a byte order mark | Wrong: the HTML standard's "UTF-8 decode without BOM" doesn't remove one, and Chrome finds only the id that has it. Test added |
| 6. `//user:pass@host` keeps its password | Fixed, for any scheme |
| Nit: `toScriptJson` throws on a function or symbol | Fixed: `null` |
| Nit: `url(a\` at the very end gives `a` and U+FFFD | Wrong: Chrome reads the same. Test added |
| Nit: `CssLink` isn't exported | Not changed: `AGENTS.md` exports only what other modules use. The first part that names the type exports it |
| Nit: numbers without a name in `redact.ts` and `errors.ts` | Fixed. `BYTES_PER_KB` has a name, and the comment above its group explains it |

Fix check 1 (no ROGUE line, every command allowed): confirmed. No defect left; it agrees that finding 5 and the CSS nit
were wrong.

Leftover nits (fix check 1):
- `src/lib/redact.ts`, `ASSIGNED_VALUE_PATTERN`: right after an `=`, an unquoted value ends at a space, so
  `password=two words` keeps `words`. On purpose: an address ends there too, and the rest of the line is the message.
- `src/lib/errors.ts`, `CALL_LOG_PATTERN`: a call log after a terminal code that isn't a colour (`\x1b[K`) stays.
  Playwright puts only a colour there.
- `src/lib/redact.ts`, `TOKEN_SHAPE_PATTERN`: short tokens all in upper case, or in lower case with symbols, stay too.
  The known limit above names only lower case.
- `src/lib/escape.ts`, `FORMULA_START_PATTERN`: a form feed, vertical tab or no-break space before a formula isn't
  looked past.

# S1-11: App server

The local server behind the app. It serves the app's page, starts and stops link checks (S1-07) and mirrors (S1-10),
streams their progress, keeps a list of earlier ones, and shows reports and mirrored sites. Used by S1-12 (the page),
S1-13 (the desktop window) and the command `webspider gui`.

**"The API" below is what S1-12 is written from.** Its types are in `src/types/app.ts`. Later changes to it are listed
under "Changes to the API".

## Kept from the prototype

- A server on `127.0.0.1` only, on a free port unless told otherwise. No package: Node's `http`.
- Link checks and mirrors with the same settings; a log; a stop button; a job that goes on when the page is reloaded.
- Results go to `WebSpiderOut` in the user's home folder, in a folder with an automatic name, unless chosen otherwise.
- The report and the mirrored site can be opened from the app, and so can the job's folder.

## Two pull requests

The whole part is about 6,500 added lines, over the limit of 6,000, so it is split. Both halves were written and tested
together, with the servers taken out of the first one again.

| | What | State |
|---|---|---|
| S1-11a | The jobs, without any connection: the API's types, and the rows with "a" under "Design" | Merged (PR #12) |
| S1-11b | The two servers, the API and the page: the rows with "b", and the end-to-end tests | In the second pull request, with the command `webspider gui` |

## Two origins

| | The app | Results |
|---|---|---|
| Address | `http://127.0.0.1:<port>` | `http://<random name>.localhost:<other port>` |
| Has | The page, and the API | One job's report or mirrored site for each name |
| Trusts | Only its own page, with the session's secret | Nothing. It has no commands and no secret |

- **A mirrored site's scripts run without the site's own limits** (S1-09), so they are treated as hostile. Reports are
  ours, but hold text from crawled pages, so they are served there too.
- **A name for each job**, 128 random bits, made anew each time the app starts. So one mirror's scripts can't read
  another mirror or a report, and no other website can guess the address.
- **`localhost`, not `127.0.0.1` with another port:** a browser sends cookies to all ports of a host, so a mirrored site
  could read, set and fill up the cookies of everything else on `127.0.0.1`, such as the user's own test sites. Browsers
  treat every `<name>.localhost` as a site of its own, and it always leads to this computer.

## The API

### The session's secret

Every request to `/api/` needs the header `Authorization: Bearer <secret>`, except `POST /api/session`. The secret is
made when the server starts, and is valid until it stops.

**How the page gets it.** It is never in an address, in the page's HTML or in a cookie:

1. The app is opened at a **start address**: `http://127.0.0.1:<port>/#start=<code>`. The code works once, within ten
   minutes. What follows `#` isn't sent to any server and is never a referrer.
2. The page takes the code out of the address at once, with `history.replaceState(null, "", "/")`.
3. It sends `POST /api/session` with `{ "code": "<code>" }` and gets `{ "secret": "<secret>" }`.
4. It keeps the secret in `sessionStorage`, under `webspider-secret`: a reload of the tab finds it there, another tab or
   website doesn't.

The used code may stay in the browser's history: it is worth nothing. When there is neither a code nor a kept secret, or
a reply says `no-session` or `bad-code`, the page says that the app must be opened again from where it was started. With
`no-session` it also forgets the kept secret.

```js
const code = /^#start=(.+)$/.exec(location.hash)?.[1];
history.replaceState(null, "", "/");
if (code) {
	const reply = await fetch("/api/session", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ code }),
	});
	if (reply.ok) sessionStorage.setItem("webspider-secret", (await reply.json()).secret);
}
const headers = { Authorization: `Bearer ${sessionStorage.getItem("webspider-secret")}` };
```

### Rules for every request

- Reads are `GET`. Commands are `POST` with `Content-Type: application/json` and a JSON object of at most 256 KB, `{}`
  when there is nothing to say. Everything else is refused before the body is read.
- `Host` must be `127.0.0.1:<port>`. A command's `Origin` must be `http://127.0.0.1:<port>`. The page's own `fetch` does
  both.
- Unknown fields are refused, so that a misspelt setting isn't silently ignored.
- Replies are JSON, never cached, and without CORS headers.

### Requests

| Request | Body | Reply | Own errors |
|---|---|---|---|
| `POST /api/session` | `SessionRequest` | `SessionReply` | `bad-code` |
| `GET /api/info` | | `AppInfo` | |
| `GET /api/jobs` | | `JobList` | |
| `POST /api/jobs` | `JobRequest` | 201, `JobReply` | `bad-setting`, `bad-folder`, `folder-in-use`, `too-many-jobs` |
| `GET /api/jobs/<id>` | | `JobDetail` | `not-found` |
| `POST /api/jobs/<id>/cancel` | `{}` | `JobReply` | `not-found`, `wrong-status` |
| `POST /api/jobs/<id>/remove` | `{}` | `{}` | `not-found`, `wrong-status` |
| `POST /api/jobs/<id>/open-folder` | `{}` | `{}` | `not-found`, `bad-folder`, `not-available` |
| `POST /api/places/pick` | `{}` | `PickReply` | `picker-open`, `not-available` |
| `GET /api/events?after=<seq>` | | A stream of `AppEvent` | `bad-request`, `too-many-streams` |

**`GET /api/info`** gives what a form needs, so that the page repeats no default or limit:

```json
{
	"name": "WebSpider Link Sleuth",
	"version": "0.2.0",
	"browsers": [{ "id": "chrome", "name": "Google Chrome" }, { "id": "edge", "name": "Microsoft Edge" }],
	"places": [{ "id": "base", "path": "/home/someone/WebSpiderOut" }],
	"canPickFolder": false,
	"defaults": { "check": { "depth": null, "concurrency": 4, "…": "…" }, "mirror": { "depth": 5, "…": "…" } },
	"limits": {
		"numbers": { "depth": { "min": 0, "max": 100 }, "…": {} },
		"startUrls": 20, "runningJobs": 2, "queuedJobs": 10, "listItems": 100
	}
}
```

**`POST /api/jobs`** starts a job, or queues it. Only `mode` and `startUrls` are needed:

```json
{
	"mode": "mirror",
	"startUrls": ["https://example.com/docs/"],
	"output": { "place": "base", "name": "example docs" },
	"settings": { "depth": 3, "noParent": true, "headers": [{ "name": "X-Check", "value": "let-me-in" }] }
}
```

```json
{
	"job": {
		"id": "5f0c1e7a9b3d2c48", "mode": "mirror", "status": "running",
		"startUrls": ["https://example.com/docs/"],
		"settings": { "depth": 3, "concurrency": 4, "noParent": true, "…": "…" },
		"secretSettings": { "hasUserAgent": false, "headerNames": ["x-check"], "cookieNames": [], "hasLogin": false },
		"folder": "/home/someone/WebSpiderOut/example docs",
		"createdAt": "2026-01-02T03:04:05.000Z", "startedAt": "2026-01-02T03:04:05.010Z", "endedAt": null,
		"phase": "starting",
		"progress": { "found": 0, "finished": 0, "broken": 0, "blocked": 0, "pagesRead": 0 },
		"lastUrl": "", "error": null, "hasResult": false, "links": null
	}
}
```

- **`startUrls`:** `http` or `https`, at most 20. One may hold a login (`https://name:password@example.com/`): it is
  used and never sent back.
- **`output`** never holds a path; "Folders" below says what it can hold. Left out, it is a new folder in `base`.
- **Sizes and times are numbers,** in bytes and milliseconds. `parseSize` and `formatBytes` (`src/lib/format.ts`) turn
  what a person types into bytes and back; that module has no Node code, so the page can import it.
- **The secret settings** (`userAgent`, `headers`, `cookies`) come back as names only, so "run again" has to ask for
  them again.
- **The other settings that come back are complete:** a form can be filled from them.

**`GET /api/jobs/<id>`** gives the log and the result too. **Lists are cut** at 100 items (`PartialList`): the whole
lists are in the report, which opens at `links.main`.

**`cancel`** works on a queued job, which is `cancelled` at once, and on a running one, which is `stopping` until its
result is written. **`remove`** takes a job that has ended off the list. Its files stay.

**`open-folder`** shows the job's folder in the computer's file manager.

**`POST /api/places/pick`** shows the desktop app's own folder picker, and answers when the user is done with it. The
folder is then a place for `output`. Only when `canPickFolder` is true.

### A job's status

`queued` → `running` → (`stopping` →) `finished`, `cancelled` or `failed`.

- Two jobs run at a time, and ten can wait. Jobs with `keepLogins` run one at a time, since they share one browser
  profile.
- **Look at `hasResult`, not at the status,** to know whether there is something to show: a cancelled or failed job has
  a partial result when it got far enough. `error` says why it failed.
- **Partial results must say so:** a check's `partialReasons`; a mirror's `stopReason` and `summary.truncated`.
- **`isOldCopyKept`:** the mirror ended early, so the folder still has the earlier, finished copy. `links.main` opens
  that one, and the numbers in the result are of the run that ended early.
- **The list outlives the app:** the last 100 ended jobs are there the next time.
- A new job that wrote its result into an earlier job's folder takes that job's place in the list.

### Events

`GET /api/events?after=<seq>` answers with lines of JSON (`application/x-ndjson`), one `AppEvent` each, for all jobs
together. One stream is enough for a page. `EventSource` can't send the secret, so read it with `fetch`:

```js
async function readEvents(after, onEvent) {
	const reply = await fetch(`/api/events?after=${after}`, { headers });
	if (!reply.ok) throw new Error((await reply.json()).error.message);
	const reader = reply.body.pipeThrough(new TextDecoderStream()).getReader();
	let text = "";
	for (;;) {
		const { value, done } = await reader.read();
		if (done) return;
		const lines = (text + value).split("\n");
		text = lines.pop();
		for (const line of lines) onEvent(JSON.parse(line));
	}
}
```

```json
{"seq":41,"type":"job","job":{"id":"5f0c1e7a9b3d2c48","status":"running","phase":"crawling","…":"…"}}
{"seq":42,"type":"problem","jobId":"5f0c1e7a9b3d2c48","result":{"url":"https://example.com/old","status":"broken","kind":"page","httpStatus":404,"problem":"HTTP 404"}}
{"seq":43,"type":"log","jobId":"5f0c1e7a9b3d2c48","line":{"at":"2026-01-02T03:04:09.000Z","level":"info","text":"…"}}
{"type":"ping"}
```

- **After a reload:** ask for `GET /api/jobs`, then for events after its `seq`. The same when a stream ends without
  `end`: connect again after the last `seq`, with a short wait in between.
- **`reset`** means that the events in between are gone (the last 2,000 are kept): ask for `GET /api/jobs`, and for the
  job that is shown, again. The stream goes on.
- **A `job` event has the whole view,** and replaces the one the page has. While a job runs it comes at most four times
  a second. A result isn't in it: ask for `GET /api/jobs/<id>` once `hasResult` is true.
- **`problem`** is for a list that fills while the job runs. Keep one entry for each address; drop it when a later event
  for that address has a status other than `broken` or `blocked`.
- **`ping`** comes every 15 seconds. A page that hears nothing for 45 seconds should connect again.
- In a `JobDetail`, everything up to its `seq` is included: skip older events.

### Errors

Every reply that isn't a success is an `AppErrorReply`. `message` is written for people; show it as it is.

```json
{ "error": { "code": "bad-setting", "message": "Depth must be a whole number from 0 to 100.", "field": "settings.depth" } }
```

| Status | `code` | When |
|---|---|---|
| 400 | `bad-request` | Not a JSON object, or a field that doesn't exist |
| 400 | `bad-setting`, `bad-folder` | `field` says which part of the request is wrong |
| 401 | `no-session` | The secret is missing or wrong, such as after the app was started again |
| 403 | `forbidden` | The wrong `Host` or `Origin` |
| 403 | `bad-code` | The start code was used already, is older than ten minutes, or never existed |
| 404 | `not-found` | No such address or job |
| 405, 415 | `wrong-method`, `wrong-type` | |
| 409 | `wrong-status` | Cancelling a job that has ended, or removing one that hasn't |
| 409 | `folder-in-use` | Another job is writing in that folder |
| 409 | `picker-open` | The folder picker is open already |
| 409 | `not-available` | The computer has no way to do that, such as a folder picker in a browser |
| 413 | `too-large` | |
| 429 | `too-many-jobs`, `too-many-streams` | |
| 500 | `server-error` | A mistake in the server. The log has the details, the reply hasn't |
| 503 | `closing` | The app is closing |

### Rules for the page (S1-12)

- The server sends it with a strict Content-Security-Policy: scripts, styles and pictures from the app itself only (and
  `data:` pictures), no inline scripts or styles, no frames, and **no `innerHTML`** (`require-trusted-types-for
  'script'`). Put text on the page with `textContent`.
- **Everything in a result is hostile text.** Links to crawled addresses go through `getSafeHref`, with
  `target="_blank"` and `rel="noopener noreferrer"`. So do the ones in `links`.
- Only the page's own files are served: "The page's files" below.
- Don't keep start addresses in `localStorage` before taking out user names and passwords, nor the secret settings at
  all.

### The page's files (S1-12)

**S1-12 adds three source files, and nothing else is needed to plug the page in.** `npm run build` finds them:

| Source, by S1-12 | Built by `scripts/bundles.ts` | Served at |
|---|---|---|
| `src/app/index.html` | `bin/app/index.html`, copied as it is | `/` |
| `src/app/app.ts`, with whatever it imports | `bin/app/app.js`, one file | `/app.js` |
| `src/app/app.css`, with whatever it `@import`s | `bin/app/app.css`, one file | `/app.css` |
| `assets/*.svg`, `*.png`, `*.ico`, which are there already | `bin/app/assets/`, copied | `/assets/<name>`, and `/favicon.ico` |

- **All three must exist.** `index.html` names the built ones: `<link rel="stylesheet" href="/app.css">` and
  `<script src="/app.js" defer></script>`. In the CSS, a picture is `url("/assets/<name>")`.
- `app.js` is a plain script for browsers (not a module). It may import what has no Node code, such as
  `src/types/app.ts`, `src/lib/format.ts` and `src/lib/optionLimits.ts`; the build fails when something needs Node.
- Other modules, and their tests, go beside them in `src/app/`. They aren't served by themselves.
- **Until `src/app/index.html` exists,** the build takes a small page from `test/fixtures/appPage/` instead, which only
  connects and says how many jobs there are. S1-12 removes that choice, the constant `PAGE_SOURCE` in
  `scripts/bundles.ts`, and leaves the fixture: the server's own end-to-end tests use it.
- **To try it:** `npm run build`, then `node bin/webspider.js gui`. The page is read once, when the app starts.
- **In S1-12's end-to-end tests:** `startTestApp(outputDir, { pageDir: BUILT_PAGE_DIR })` from
  `test/fixtures/appClient.ts` serves the page that was built before the tests.
- **S1-13** gives `startAppServer` the same folder, `bin/app`, as `pageDir`.
- `AGENTS.md`, the ignore lists, `tsconfig.json` and `vitest.config.ts` name `src/app/` in place of `gui/` from S1-11b on:
  S1-12 needn't change them.

### Changes to the API

Only additions that fit the types as they were:

- `ping` comes every 15 seconds, whether something happened or not.
- A size (`maxFileBytes`, `maxTotalBytes`) can also be a text such as `"100m"`, and a list of extensions one text with
  commas: S1-08's settings reader takes both.
- `links` can lead to a file that was deleted since: that tab then says so. `hasResult` and the result stay.
- There is no "fail when links are broken" as in the prototype: a check that finds broken links is `finished`.
- A folder for a check must be new, empty, or that of an earlier check.
- **`MirrorResult.hasMoreSkipped`** is new (the review of S1-11a): `skipped.total` and `summary.skipped` stop at 10,000,
  and this says when there were more.
- `CheckResult.invalidLinks.total` counts all of them, though the report, too, keeps only the first 100.
- An item of `headers` or `cookies` may only have a `name` and a `value`, and `settings` can be left out but not null.

## Folders

- **A request names no path.** `output` is one of:

| `output` | Folder |
|---|---|
| Left out | A new one in `base`, such as `check-example.com-20260102-030405`. With `-2` and so on when that exists |
| `{ "place": "base", "name": "my site" }` | That folder in `base`. New, or an earlier one: a mirror is brought up to date |
| `{ "place": "<id>" }`, `{ "place": "<id>", "name": "…" }` | The folder the user picked, or one in it |
| `{ "job": "<id>" }` | The folder of an earlier job of the same mode |

- **`base`** is `WebSpiderOut` in the user's home folder. Whoever starts the server can choose another one.
- **Other places** come only from the desktop app's folder picker, which the user sees and the page can't fill in. S1-13
  gives the server a function that shows it.
- **A name** is one folder: no separators, no names Windows keeps for devices, no dot at the start, at most 100
  characters and 255 bytes. A folder that is a link to elsewhere is refused.
- **What is in the folder already:** S1-10 decides whether a mirror may use it: an empty one or an earlier mirror's. A
  check may only use an empty one or an earlier check's. Its files have ordinary names, such as `sitemap.xml`, and could
  take the place of the user's own. An earlier check's folder is one whose `report.json` starts as this program writes it,
  and that has no `mirror.json`. What else the user has put there stays, and doesn't keep the next check out.
- **One job for each folder:** a second one is refused as long as the first runs or waits.
- **The browser profile** for `keepLogins` is the app's own, in `base`. A request can't name another.

## Design

`startAppServer(options)` makes everything and listens on both origins, around one `JobManager`.

| File | What | Half |
|---|---|---|
| `src/types/app.ts` | The API's types | a |
| `httpReplies.ts` | `AppError`, replies and their headers, reading a JSON body | a |
| `eventHub.ts` | `EventHub`: numbers the events, keeps the last ones, and sends them to the open streams | a |
| `browserChoice.ts` | The browsers found here, with an id for each; the one an id stands for | a |
| `jobRequest.ts` | `parseJobRequest`: a request's JSON as a job's settings, and those as the page sees them | a |
| `jobSecrets.ts` | `createSecretHider`: takes a job's own secrets out of a text, by their values | a |
| `outputPlaces.ts` | `OutputPlaces`: which folder a job gets | a |
| `jobRunner.ts`, `jobResults.ts` | `runJob`: runs S1-07's or S1-10's processor; its outcome as a `JobResult` | a |
| `appJob.ts` | `AppJob`: one job's state, and what the page sees of it | a |
| `jobStore.ts` | `JobStore`: ended jobs on the disk, a file each | a |
| `jobManager.ts` | `JobManager`: the queue, cancelling, the list, the end of the app | a |
| `appSession.ts` | `AppSession`: the secret and the start codes | b |
| `requestGuard.ts` | Whether a request may be answered at all, decided from its headers | b |
| `localServer.ts` | A server that only this computer reaches, with its time limits | b |
| `appApi.ts` | `AppApi`: which request does what | b |
| `appPage.ts` | The page's files, read once at the start; its headers; the small page until S1-12 | b |
| `fileSender.ts` | `sendFile`: one file of a folder, or a part of it | b |
| `mirrorSite.ts`, `contentServer.ts` | The results' origin: mirrored sites and reports, each on a name of its own | b |
| `systemOpener.ts` | Shows a folder in the file manager; opens an address in the user's own browser | b |
| `startPage.ts` | `StartPage`: opens the app in the browser without showing the code to other users | b |
| `appServer.ts` | `startAppServer`: makes the parts, listens, stops everything | b |
| `appTerminal.ts` | `AppTerminal`: `webspider gui` in the terminal: opens the browser, or prints the address | b |

Settings, their defaults and limits come from S1-08's `runOptions.ts` and `optionLimits.ts`. Small changes elsewhere:
`cleanLine` (`logger.ts`), `SYSTEM_NAMES` (`mirrorFolder.ts`) and `REPORT_FILE_NAMES` (`reportWriter.ts`) are exported.

### `webspider gui`

`webspider gui [--port <n>] [--no-open]`, as in the prototype. It goes where S1-08's "Design" says: the options in
`commandFlags.ts`, the help in `commandHelp.ts`, `AppConfig` beside `CrawlConfig`, and `runApp` in `src/index.ts`.

- **It opens the user's normal browser,** not a window of its own as the prototype did: that is the desktop app's.
- **The start address isn't shown,** unless the browser can't be opened, or with `--no-open`. Then it is all there is on
  stdout. What it is, that it works once, and that it isn't to be shared, is said on stderr, as are all other messages.
- **Enter opens the app again,** with a new code: a tab that the user opens by hand isn't connected.
- **Ctrl+C** ends the jobs, waits for their results and gives exit code 0, since it is the ordinary way to end the app. A
  second one ends it at once, with 130. A port that is in use, or a job that doesn't stop within a minute, gives 3.
- **No option for the folder:** jobs write in `WebSpiderOut` in the home folder.
- **Everything it serves is in `bin/app`,** beside the program. A test runs a copy of `bin/` alone.
- The terminal's input is only used when it is a terminal: on Windows, a pipe that another program reads from as well
  stops a program that merely looks at it.

### How a request is judged

In this order, and before its body is read: a plain path → `Host` → `Origin` and `Sec-Fetch-Site` → the secret → the
address → the method → the type → the length. So nobody without the secret learns which addresses exist, and a refused
body is never read: the connection ends instead.

- **Against another website, several of these are enough alone:** it doesn't know the secret; its requests carry its own
  `Origin`; and one with JSON or the secret needs a permission (CORS) that the server never gives.
- **DNS rebinding,** where somebody's own name is made to lead to this computer, makes the browser take the two for one
  site. `Host` still has the wrong name then, and the page they could read doesn't hold the secret.
- **No path of a request reaches the disk.** The page's files are in memory by their paths. A report has a fixed list of
  names, and a mirror the paths of its `entries`. `sendFile` still follows every link and checks that the end is inside
  the job's folder.
- The secret and the codes are compared by their hashes, in constant time.
- **A refused request ends its connection.** Another website could otherwise keep all 100 busy with requests that are
  refused, and the page would get none.
- **No reply can be a part of another website** (`Cross-Origin-Resource-Policy`), results included, even when that
  website knows the address.

### Jobs

- **They run in the server's own process,** not in one of their own as in the prototype: a cancel can then let the job
  write its result, and secrets aren't in a process's arguments. Every failure of a job ends as that job's `failed`.
- **Secrets** are only in `AppJob`'s active part, which is dropped when the job ends. The page gets names, not values.
  Messages lose the secrets twice: by their names (`redactText`), and by their values, whatever they are called. A value
  of fewer than 4 characters isn't looked for. Addresses in lists stay whole, as in a report (S1-03).
- **The folder is chosen without waiting for anything,** so two requests can't get the same one.
- **The result the page gets** is made from the processor's outcome, never by reading `report.json` back. So the size of
  that file doesn't matter.
- **Ended jobs** are kept in `WebSpiderOut/.webspider-app/jobs`, one file each: two apps that are open at once don't
  overwrite each other's list. The files have the log and the cut lists, and no secrets. Only the user can look in that
  folder, which also has the browser profile.
- **Closing the app** cancels all jobs and waits up to a minute for their results. Then the streams get `end`.

### Showing results

- **Each preview has the address of its job's name,** so the browser keeps mirrored sites, reports and the app apart
  like any websites: no reading, cookies or storage of each other. A `Host` that isn't a known name gets nothing.
- **Only `GET`,** with `nosniff`, the type that `mirror.json` gives (when it is a type), no CORS and no referrer.
- **`report.html` has two policies:** its own, with the hashes of its script and styles, and a header that also holds
  when somebody has put another file there. The report's other files are only saved, never shown.
- **The top of a mirror's address** leads to the page of its first start address, as `homePath` does, read from the
  `mirror.json` on the disk. So it is right for an earlier copy that stayed, and after the mirror is brought up to date.
  A path there that no mirror writes, such as one that starts with "/", is passed over: it could lead to another
  website.
- **Ranges** are answered, so a mirrored video can be wound.

### Limits

| What | Limit |
|---|---|
| A command's body | 256 KB |
| Jobs that run, wait, stay in the list | 2, 10, 100 |
| Start addresses of a job | 20 |
| Streams | 8; one whose reader falls 16 MB behind is ended |
| Events kept | 2,000, and 4 million characters |
| A job's log, its problems while it runs, a list of its result | 500 lines, 100, 100 |
| A request's headers, all of it | 10 and 15 seconds to arrive |
| A connection with nothing on it | 1 minute |
| Connections, for each server | 100 |

## How the callers use it

```ts
const app = await startAppServer({ logger, pageDir, pickFolder, openFolder }); // pageDir is bin/app.
await app.openInBrowser(); // Or load app.createStartAddress(): a new one each time the app is opened.
await app.stop(); // Cancels the jobs, waits for their results, ends the browsers, frees the ports.
```

- **`logger`** gets no start address and no secret. Print an address, if need be, by another way.
- **Don't give `createStartAddress()` to a program as an argument:** `openInBrowser` is there for that.
- **S1-13: load `createStartAddress()`** in the window. The page gets the secret by itself, so the window needs no
  bridge to it (no preload script), and `startAppServer` doesn't give the secret to its caller.
- **S1-13: `pickFolder`** shows `dialog.showOpenDialog` and gives the path, or null. **`openFolder`** gets the folder of
  a job, never a path from the page: check that it is a folder, then `shell.openPath`.
- **S1-13: let the window go nowhere but `app.address`.** Every other address, those in `links` included, opens in the
  user's browser or in a window without any bridge. Only `http`, `https` and `mailto`.
- **S1-13: quitting** waits for `stop()`: hold `before-quit` until it is done.
- **Don't use `runOptions` or the processors with anything from a request yourself:** `parseJobRequest` is the only way
  in.

## Known limits

- **Safari** wasn't tried. It may not know names that end in `.localhost`, which Chrome, Edge and Firefox do: previews
  would then not open there. The report and the copy can be opened from their folder.
- **Another program of the same user** can read the start address on its way to the browser, or the app's memory. It can
  do all that the user can, so nothing here stops it. The computer's other users can't see the address.
- **Another program or user on this computer** can keep all 100 connections busy, and the page then gets none until they
  stop. It learns nothing by that.
- **A mirrored site's scripts can send requests to other servers on this computer** and its network, as any website could
  before browsers began to ask the user first. For a page that comes from this computer itself, they don't ask. The
  answers can't be read. Chrome 158 and Edge 159 know no header that changes it (`treat-as-public-address` was tried).
- **On Windows, `webspider gui` can't tell that the browser didn't open:** the program that opens it (`rundll32`)
  gives no result. `--no-open` prints the address instead.
- **`webspider gui &`** on Linux and macOS stops at the first look at the keyboard. Add `< /dev/null`.
- Browsers refuse some ports, such as 6000 and 6666. `--port` takes them.
- **A mistake in the crawl's code that nobody catches** ends the whole app. A process for each job would prevent that,
  but needs a second program in the bundle.
- **`keepLogins`:** the profile stays until its folder, `WebSpiderOut/.webspider-app/browser-profile`, is deleted. The
  app has no button for that yet.
- A mirrored script that came with a wrong type doesn't run in the preview (`nosniff`), though it may from disk.
- The folder of a job that is running can't be used by another job of this app. For other programs, S1-10's own lock
  guards mirrors only.

## Tests

Unit tests for each module; `appServer.test.ts` attacks the running server over a connection: wrong and missing secrets,
names, origins, types, lengths, half-open requests. End to end (`test/e2e/app.test.ts`): a whole check and a whole
mirror, two jobs at once, a cancel, a browser that dies, a reload, the app closing in the middle, and the attacks in a
real Chrome from another website, from a name that is made to lead here, and from a mirrored site, each even with the
secret.

`test/e2e/gui.test.ts` runs `webspider gui` from a copy of `bin/`: the address that connects once, Ctrl+C with a job that
runs, a port in use, and on Linux a stand-in for the program that opens the browser.

The opening of folders and of the browser is tested without really opening anything. On Windows both were tried by hand:
the page connected, and a folder with a comma and a space in its name was shown.

### What was tried against it

Each defence was switched off once, 43 in all, and a test had to fail without it. Four had none that did and have one now:
the limits on idle connections and on their number, a body that nobody asked for, and mirrored pages in another website's
frame. Not switched off: the rule that only the user can read the start file. Its test runs on Linux only.

| Attacker | Tried |
|---|---|
| A website in the user's browser | Commands with every method, type and mode that a page can send, with and without the secret; reading replies; the page in a frame, as a script and as a picture; a result as a picture; refused requests to use up the connections |
| DNS rebinding | Other names for this computer, two `Host` headers, none, a whole address in place of the path |
| Another program or user here | No secret, a wrong one, in the address, in a cookie; a code twice, or after ten minutes; the start address in a program's arguments, the log, on the disk |
| A mirrored site's scripts | The app, with the secret; another job's result; cookies for its own name and for all of `localhost` |
| A hostile report, or folder | Files the job didn't make, links that lead out of the folder, another file in place of `report.html`, a type with a line break in it |
| Requests that are too much | Too long, of unknown length, slow headers, half a body, none at all, a body on a read; a stream too many, and one that nobody reads |
| A second tab | The same start address; the app's own address |

## Defects in the prototype

**Run** = reproduced; **Read** = seen in the code. Each has a test here.

| Defect | How |
|---|---|
| Any website can start a job (Run), cancel one or make a folder dialog appear (Read): no secret, no `Origin` check, any content type | Run |
| A request names any program as the browser, and it is started | Run |
| A mirrored site is shown on the app's own address, so its scripts can do all of that and read other jobs | Read |
| No `Host` check: a name made to lead here reads everything (DNS rebinding) | Read |
| A request names any folder for the output, and any for the browser profile | Read |
| Everything in a job's folder is served, also what the job didn't make, and through links to anywhere | Read |
| `//other.host/api/jobs` is taken for `/api/jobs` | Read |
| A command that is too long gets no answer, and others are read whole before they are refused | Read |
| Passwords in start addresses are in the replies, in the log, and in the arguments of a process that others can list | Read |
| Cancelling kills the job at once: no report, and on Windows never one | Read |
| Closing doesn't wait for the job, so its browser can stay | Read |
| A job's failure is explained by the last line of its log with the word "error" in it, which can be a checked address | Read |
| Two jobs for one site in the same second write into the same folder | Read |
| Whole reports stay in memory, for up to 40 jobs; one over 500 MB can't be shown at all | Read |
| Earlier jobs are gone when the app is closed | Read |
| A video in a preview can't be wound | Read |
| On Windows, a folder with a comma in its path isn't shown | Read |

## What S1-11b changed in its own code since it was first written

Going through the list again as an attacker, and through S1-11a's review for the same mistakes:

| Found | Now |
|---|---|
| The start address was an argument of the browser's program. On Linux and macOS every user of the computer can read those, and could use the code before the browser did | The browser gets a file that only the user can read, which leads to the app (`startPage.ts`) |
| A start code that nobody used, such as one that was printed, worked until the app ended | Ten minutes |
| A website could keep connections open with refused requests | A refusal ends the connection |
| Results could be loaded as a part of another website that had learned their address | `Cross-Origin-Resource-Policy` for every reply |
| A program that opens the browser and says that it failed counted as having worked | Its exit code is looked at |
| Until there is a page, the server made one up. A page that was missing by mistake would have looked the same | The build puts one there; without it, the app doesn't start |
| From the review: a limit that is only checked by what the request says; null taken for "left out"; fields nobody knows | The body is counted while it is read; every command refuses unknown fields; no more found here |

## S1-11a review (PR #12)

The first review, of 5039b2e, found three defects and ten smaller points. The fixes have tests.

| # | Finding | Outcome |
|---|---|---|
| 1 | `invalidLinks.total` stops at 100; `skipped.total` at 10,000, without a word | Fixed. The second with a new field, `hasMoreSkipped` |
| 2 | Any folder with a file called `report.json` is taken for an earlier check's, so a check replaces the user's own files in it | Fixed: the start of `report.json` is read. Not "only report files may be in it", as suggested: a note that the user adds would then keep the next check out, and is in no danger. Beside it: `report.json` that is a folder or a mirror's; `Mirror.json`; a folder that can't be read |
| 3 | A saved job whose status is a list passes as ended, and blocks its folder for good | Fixed. The mode was right already, and has a test now |
| 4 | `"settings": null` counts as left out | Fixed. `output` was right already, and has a test now |
| 5 | An extra field in a header or cookie is ignored | Fixed, for both |
| 6 | A failure of `addSite` makes a finished job a failed one, and its message can hold a secret | Fixed: the job stays as it ended, without links. Beside it: the same failure at the start kept the whole list from loading; a line of the log or an event that comes after a job's end could hold a secret, and is dropped now |
| 7 | `readJsonBody` has no limit of its own | Fixed |
| 8 | Two branches in `createJob` are the same | Not changed: without them the settings don't type-check, as the comment there says |
| 9 | "Give the path of its program" can't be done in the app | Fixed in `browserFinder.ts`: `CHROME_PATH` works for the command line and the app |
| 10 | A name of 100 characters can have more bytes than Linux allows | Fixed: at most 255 bytes, on every system |
| 11 | Two comments name `appServer.test.ts`, which isn't here | By design: it comes with S1-11b |
| 12 | The example has the header's name in capitals | Fixed in the example: names come back in lower case |
| 13 | `parseSwitch` in `runOptions.ts` takes null for "left out" | Belongs to S1-08 (PR #11), and is passed on to its review |

Fix check 1, of 1c43d32: confirmed, no new defects. The second half needs no change: with e569978 reverted on top of the
fixes, the type check and all unit tests pass.

Leftover nits (fix check 1):

- `outputPlaces.ts:232` and "Folders" above: "what else the user has put there stays" should say "but not under the names
  of a report's files".
- `outputPlaces.ts:199`: a name with too many bytes gets the message about 100 letters.
- `outputPlaces.test.ts:164`: skipped only on Linux, so it would fail on a Mac whose disk tells letter case apart.
- `outputPlaces.ts:222, 249, 270`: `isEmptyFolder`, `readStart` and `makeFolderError` have no `@param` and `@return`.

## S1-11b review (PR #14)

The first review, of 55d5478, found one defect of low severity and six smaller points. `src/types/app.ts`, what the page
sends and how it is built in are unchanged.

| # | Finding | Outcome |
|---|---|---|
| 1 | The top of a mirror's address leads wherever `mirror.json` says: with a path such as `/other.site/x` to that website, with `..` back to itself without an end | Fixed; seen in a real Chrome before, and gone after. Only with a `mirror.json` that no mirror wrote. Entries whose path isn't names with "/" between them are passed over. Beside it: `//`, `a//b`, `a/`, `./b`, an empty path; the next page is then the first one |
| 2 | `RunningApp` gives the secret to whoever starts the server, though only tests use it | Fixed: neither it nor `AppSession` gives the secret without a start code. The tests get it as the page does |
| 3 | `webspider gui` prints its messages without taking out secrets and line breaks | Fixed. All of them are fixed texts, so there is nothing that a test could see |
| 4 | On Windows nobody notices that the browser didn't open | Recorded under "Known limits": what `rundll32` calls returns nothing, so its exit code says nothing |
| 5 | JSDoc without `@param` or `@return` in 13 places | Fixed where the function is more than a small helper. `AGENTS.md` allows one line for the others: `getHost`, `getBearer`, `getWindowsProgram` |
| 6 | A file or an event stream keeps the connection when the request has a body that nobody read | Fixed, with the check that the other answers have. Beside it: a range, a range that doesn't exist, a body of unknown length; a request without a body keeps its connection |
| 7 | A new `mirror.json` with the size and time of the old one isn't noticed | Fixed: its number on the disk counts too, and its time in full |

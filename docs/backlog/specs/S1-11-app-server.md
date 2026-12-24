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

1. The app is opened at a **start address**: `http://127.0.0.1:<port>/#start=<code>`. The code works once. What follows
   `#` isn't sent to any server and is never a referrer.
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
		"secretSettings": { "hasUserAgent": false, "headerNames": ["X-Check"], "cookieNames": [], "hasLogin": false },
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
- **`ping`** comes after 15 seconds of silence. A page that hears nothing for 45 seconds should connect again.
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
| 403 | `bad-code` | The start code was used already, or never existed |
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
- The files: `gui/index.html` at `/`, `gui/app.css` and `gui/app.js` under their own names, and `assets/` at
  `/assets/<name>`. Nothing else is served. Until `gui/index.html` exists, the server has a small page of its own.
- Don't keep start addresses in `localStorage` before taking out user names and passwords, nor the secret settings at
  all.

### Changes to the API

None yet.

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
  characters. A folder that is a link to elsewhere is refused.
- `S1-10` still decides whether a mirror may use the folder: only an empty one or an earlier mirror's.
- **The browser profile** for `keepLogins` is the app's own, in `base`. A request can't name another.

## Design

`startAppServer(options)` → `AppServer` (the app's origin) and `ContentServer` (the results' origin), around one
`JobManager`.

| File | What |
|---|---|
| `src/types/app.ts` | The API's types |
| `src/lib/appServer.ts` | `startAppServer`: makes the parts, listens, stops everything |
| `src/lib/appApi.ts` | `AppApi`: which request does what |
| `src/lib/requestGuard.ts` | Whether a request may be answered at all, decided from its headers |
| `src/lib/httpReplies.ts` | Replies, their headers, `AppError`, and reading a JSON body |
| `src/lib/appSession.ts` | `AppSession`: the secret and the start codes |
| `src/lib/appPage.ts` | The page's files, read once at the start; the placeholder |
| `src/lib/eventHub.ts` | `EventHub`: the last events, and the open streams |
| `src/lib/jobRequest.ts` | `parseJobRequest`: a request's JSON as settings |
| `src/lib/outputPlaces.ts` | `OutputPlaces`: which folder a job gets |
| `src/lib/jobManager.ts` | `JobManager`: the queue, cancelling, the list |
| `src/lib/appJob.ts` | `AppJob`: one job's state, and what the page sees of it |
| `src/lib/jobRunner.ts` | `runJob`: runs a check or a mirror, and gives its result |
| `src/lib/jobResults.ts` | A report or a manifest as a `JobResult` |
| `src/lib/jobStore.ts` | `JobStore`: ended jobs on the disk |
| `src/lib/contentServer.ts` | `ContentServer`: reports and mirrored sites, each on a name of its own |
| `src/lib/systemOpener.ts` | Opens a folder in the file manager, or an address in the user's browser |

The rest of this section is completed with the code.
